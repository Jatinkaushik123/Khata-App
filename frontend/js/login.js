/* Login + first-time setup screen.
   Login: email + reCAPTCHA → "OTP bhejo" → 6-digit OTP from email → "Login karo".
   Setup (first run): shop name, UPI, owner email, setup code from the server window, then the same OTP step.
   Too many wrong tries → the server blocks this IP; the page shows a countdown. */
(function (root) {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const RESEND_SEC = 60;

  let captchaReady = null;
  function loadCaptcha() {
    if (captchaReady) return captchaReady;
    captchaReady = new Promise((resolve, reject) => {
      root.udRecaptchaReady = () => resolve(root.grecaptcha);
      const s = document.createElement('script');
      s.src = 'https://www.google.com/recaptcha/api.js?onload=udRecaptchaReady&render=explicit';
      s.async = true;
      s.onerror = () => { captchaReady = null; reject(new Error('load')); };
      document.head.append(s);
      setTimeout(() => reject(new Error('timeout')), 15000);
    });
    return captchaReady;
  }

  const mmss = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

  /** initial: { step: 'email' | 'otp', email } (lets the app reopen straight on the OTP step). */
  function show(pub, onLoggedIn, initial = {}) {
    const app = $('#app');
    $('#tabs').classList.add('hidden');
    app.classList.add('no-nav');
    app.onclick = app.onchange = null;

    const st = {
      mode: pub.needsSetup ? 'setup' : 'login',
      step: initial.step || 'email',
      email: initial.email || '', shopName: '', upi: '', setupCode: '', otp: '',
      blockedUntil: pub.blockedSec ? Date.now() + pub.blockedSec * 1000 : 0,
      resendAt: initial.step === 'otp' ? Date.now() + RESEND_SEC * 1000 : 0,
      error: '', info: initial.step === 'otp' ? 'OTP email pe bheja gaya hai.' : '',
      busy: false,
    };
    let token = '';
    const timer = setInterval(tick, 1000);

    const name = pub.name || 'UdhaarDesk';
    const background = pub.hasLogo
      ? '<div class="login-logo-tile" aria-hidden="true"></div>'
      : `<div class="login-wm" aria-hidden="true">${Array.from({ length: 16 }, (_, i) =>
        `<p${i % 2 ? ' class="odd"' : ''}>${Array(5).fill(`<span>${esc(name)}</span>`).join('')}</p>`).join('')}</div>`;

    function blockedLeft() { return Math.max(0, Math.ceil((st.blockedUntil - Date.now()) / 1000)); }
    function resendLeft() { return Math.max(0, Math.ceil((st.resendAt - Date.now()) / 1000)); }

    function tick() {
      const cd = $('#login-cd');
      if (st.blockedUntil) {
        const left = blockedLeft();
        if (cd) cd.textContent = mmss(left);
        if (!left) { st.blockedUntil = 0; st.error = ''; render(); }
      }
      const rs = $('[data-x="resend"]');
      if (rs) {
        const left = resendLeft();
        rs.disabled = left > 0;
        rs.textContent = left > 0 ? `OTP dobara bhejo (${mmss(left)})` : 'OTP dobara bhejo';
      }
    }

    function fieldsHtml() {
      if (st.step === 'otp') {
        return `
          <p class="login-info">${esc(st.info)}</p>
          <div class="field">
            <label for="lo">OTP (6 ank)</label>
            <input class="input input-otp" id="lo" inputmode="numeric" autocomplete="one-time-code" maxlength="6" value="${esc(st.otp)}" required>
          </div>
          <p class="hint err" id="lerr" role="alert">${esc(st.error)}</p>
          <button class="btn btn-xl btn-primary btn-block" type="submit">Login karo</button>
          <div class="login-links">
            <button type="button" class="btn btn-quiet" data-x="resend" disabled>OTP dobara bhejo</button>
            <button type="button" class="btn btn-quiet" data-x="change">Email badlo</button>
          </div>`;
      }
      const setup = st.mode === 'setup' ? `
          <div class="field"><label for="ls">Dukaan ka naam</label>
            <input class="input" id="ls" autocomplete="organization" placeholder="Jaise: Sharma Kirana Store" value="${esc(st.shopName)}" required></div>
          <div class="field"><label for="lu">UPI ID <span class="muted small">(zaroori nahi)</span></label>
            <input class="input" id="lu" autocapitalize="off" spellcheck="false" placeholder="jaise 98XXXXXXXX@ybl" value="${esc(st.upi)}"></div>` : '';
      const code = st.mode === 'setup' ? `
          <div class="field"><label for="lc">Setup code</label>
            <input class="input input-otp" id="lc" inputmode="numeric" maxlength="6" value="${esc(st.setupCode)}" required>
            <span class="hint">Server wali window mein 6 ank ka code dikh raha hai.</span></div>` : '';
      return `${setup}
          <div class="field"><label for="le">${st.mode === 'setup' ? 'Aapka email (OTP isi pe aayega)' : 'Email'}</label>
            <input class="input" id="le" type="email" autocomplete="email" inputmode="email" value="${esc(st.email)}" required></div>
          ${code}
          <div class="field"><span class="label">Robot check</span>
            <div id="captcha" class="captcha-box">${blockedLeft() ? '' : '<span class="muted small">Captcha load ho raha hai…</span>'}</div></div>
          <p class="hint err" id="lerr" role="alert">${esc(st.error)}</p>
          <button class="btn btn-xl btn-primary btn-block" type="submit">${st.mode === 'setup' ? 'Setup karo, OTP bhejo' : 'OTP bhejo'}</button>`;
    }

    function render() {
      const blocked = blockedLeft() > 0;
      app.innerHTML = `
        <div class="login">
          ${background}
          <main class="login-card">
            <header class="login-head">
              ${pub.hasLogo ? '<img class="login-logo" src="/api/public/logo" alt="">' : ''}
              <h1>${esc(st.mode === 'setup' ? 'Dukaan setup' : name)}</h1>
              <p>${st.mode === 'setup' ? 'Pehli baar: dukaan aur maalik ki jaankari bharo.' : 'Udhaar khata. Sirf dukaan maalik ke liye.'}</p>
            </header>
            ${pub.testKeys ? '<p class="login-test">Test captcha chal raha hai. Asli reCAPTCHA keys backend/.env mein daalo.</p>' : ''}
            ${blocked ? `<div class="login-blocked" role="alert"><b>Bahut zyada galat koshish.</b>
              <span>Dobara try kar sakte ho: <strong id="login-cd">${mmss(blockedLeft())}</strong> baad</span></div>` : ''}
            <form id="lf" novalidate><fieldset ${blocked || st.busy ? 'disabled' : ''}>${fieldsHtml()}</fieldset></form>
          </main>
        </div>`;
      bind();
      tick();
      if (st.step === 'email' && !blocked && !st.busy) mountCaptcha(); // never re-create it mid-request
      const first = $('#lf input:not([value]), #lf input[value=""]');
      if (first && !blocked) first.focus();
    }

    function mountCaptcha() {
      token = '';
      loadCaptcha().then((g) => {
        const el = $('#captcha');
        if (!el) return;
        el.innerHTML = '';
        g.render(el, { sitekey: pub.siteKey, callback: (t) => { token = t; }, 'expired-callback': () => { token = ''; } });
      }).catch(() => {
        const el = $('#captcha');
        if (el) el.innerHTML = '<p class="hint err">Captcha load nahi hua. Internet check karke page reload karo.</p>';
      });
    }

    function readFields() {
      const v = (id) => ($(`#${id}`) ? $(`#${id}`).value.trim() : null);
      if (v('le') !== null) st.email = v('le');
      if (v('ls') !== null) st.shopName = v('ls');
      if (v('lu') !== null) st.upi = v('lu');
      if (v('lc') !== null) st.setupCode = v('lc');
      if (v('lo') !== null) st.otp = v('lo').replace(/\D/g, '');
    }

    function fail(e) {
      if (e.offline) st.error = 'Server se connect nahi ho pa raha. Server chal raha hai, check karo.';
      else if (e.status === 429 && e.data.error === 'blocked') { st.blockedUntil = Date.now() + e.data.retryAfterSec * 1000; st.error = ''; }
      else st.error = (e.data.message || 'Kuch gadbad hui.') + (e.data.triesLeft != null ? ` (${e.data.triesLeft} koshish baaki)` : '');
    }

    async function submit(e) {
      e.preventDefault();
      readFields();
      st.error = '';
      if (st.step === 'otp') {
        if (!/^\d{6}$/.test(st.otp)) { st.error = 'Email mein aaya 6 ank ka OTP likho.'; return render(); }
      } else {
        if (st.mode === 'setup' && !st.shopName) { st.error = 'Dukaan ka naam likho.'; return render(); }
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(st.email)) { st.error = 'Sahi email likho.'; return render(); }
        if (st.mode === 'setup' && !/^\d{6}$/.test(st.setupCode)) { st.error = 'Server window wala 6 ank ka setup code likho.'; return render(); }
        if (!token) { st.error = '"I\'m not a robot" pe tick karo.'; $('#lerr').textContent = st.error; return; }
      }
      const captcha = token; // take it now: the busy redraw below must not lose it
      st.busy = true;
      render();
      try {
        if (st.step === 'otp') {
          await root.UDAPI.call('POST', '/api/auth/verify-otp', { email: st.email, code: st.otp });
          clearInterval(timer);
          onLoggedIn();
          return;
        }
        if (st.mode === 'setup') {
          await root.UDAPI.call('POST', '/api/auth/setup', { shopName: st.shopName, upi: st.upi, email: st.email, setupCode: st.setupCode, captcha });
          st.info = `OTP ${st.email} pe bheja gaya hai. Email kholo (Spam folder bhi dekho).`;
        } else {
          const r = await root.UDAPI.call('POST', '/api/auth/request-otp', { email: st.email, captcha });
          st.info = `${r.message} Email kholo (Spam folder bhi dekho).`;
        }
        st.step = 'otp';
        st.otp = '';
        st.resendAt = Date.now() + RESEND_SEC * 1000;
      } catch (err) {
        fail(err);
      }
      st.busy = false;
      render();
    }

    function bind() {
      const f = $('#lf');
      f.addEventListener('submit', submit);
      f.addEventListener('click', (e) => {
        const x = e.target.closest('[data-x]')?.dataset.x;
        if (x === 'resend' || x === 'change') { readFields(); st.step = 'email'; st.error = ''; st.otp = ''; render(); }
      });
      const otp = $('#lo');
      if (otp) otp.addEventListener('input', () => { otp.value = otp.value.replace(/\D/g, '').slice(0, 6); });
    }

    render();
  }

  root.UDLogin = { show };
})(window);
