const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createCaptchaVerifier, TEST_SITE_KEY, TEST_SECRET } = require('../captcha');
const { createMailer } = require('../mailer');

function fakeFetch(reply) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: new URLSearchParams(init.body) });
    if (reply instanceof Error) throw reply;
    return { ok: true, status: 200, json: async () => reply };
  };
  fn.calls = calls;
  return fn;
}

test('Google test keys are the documented ones', () => {
  assert.equal(TEST_SITE_KEY, '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI');
  assert.equal(TEST_SECRET, '6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe');
});

test('captcha passes when Google says success', async () => {
  const f = fakeFetch({ success: true });
  const verify = createCaptchaVerifier({ secret: 's3', fetchImpl: f });
  assert.equal(await verify('tok', '1.2.3.4'), true);
  assert.equal(f.calls[0].url, 'https://www.google.com/recaptcha/api/siteverify');
  assert.equal(f.calls[0].body.get('secret'), 's3');
  assert.equal(f.calls[0].body.get('response'), 'tok');
  assert.equal(f.calls[0].body.get('remoteip'), '1.2.3.4');
});

test('captcha fails when Google says no', async () => {
  const verify = createCaptchaVerifier({ secret: 's', fetchImpl: fakeFetch({ success: false, 'error-codes': ['invalid-input-response'] }) });
  assert.equal(await verify('tok', '1.2.3.4'), false);
});

test('captcha fails closed when Google is unreachable', async () => {
  const verify = createCaptchaVerifier({ secret: 's', fetchImpl: fakeFetch(new Error('ENOTFOUND')) });
  assert.equal(await verify('tok', '1.2.3.4'), false);
});

test('empty captcha token fails without asking Google', async () => {
  const f = fakeFetch({ success: true });
  const verify = createCaptchaVerifier({ secret: 's', fetchImpl: f });
  assert.equal(await verify('', '1.2.3.4'), false);
  assert.equal(f.calls.length, 0);
});

test('mailer dev mode prints the OTP instead of emailing', async () => {
  const lines = [];
  const m = createMailer({ user: '', pass: '', log: (s) => lines.push(s) });
  assert.equal(m.devMode, true);
  await m.sendOtp('owner@example.com', '482913', 'Test Dukan');
  const out = lines.join('\n');
  assert.match(out, /DEV MODE/);
  assert.match(out, /owner@example\.com/);
  assert.match(out, /482913/);
});

test('mailer sends the OTP email through the transport', async () => {
  const sent = [];
  const m = createMailer({ user: 'shop@gmail.com', pass: 'app-pass', transport: { sendMail: async (msg) => { sent.push(msg); } } });
  assert.equal(m.devMode, false);
  await m.sendOtp('owner@example.com', '482913', 'Test Dukan');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'owner@example.com');
  assert.equal(sent[0].from, 'shop@gmail.com');
  assert.equal(sent[0].subject, 'UdhaarDesk login OTP: 482913');
  assert.match(sent[0].text, /Test Dukan ke UdhaarDesk login ka OTP: 482913/);
  assert.match(sent[0].text, /5 minute/);
});
