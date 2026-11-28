// Google reCAPTCHA v2 check: the browser gets a token when the owner ticks "I'm not a robot";
// the server asks Google whether that token is genuine, using the secret key.

// Google's documented test keys: every check passes. For development only.
const TEST_SITE_KEY = '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI';
const TEST_SECRET = '6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe';
const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';

/** Returns async (token, ip) => boolean. Anything unexpected counts as "not passed" (fails closed). */
function createCaptchaVerifier({ secret, fetchImpl = fetch }) {
  return async function verifyCaptcha(token, ip) {
    if (!token || typeof token !== 'string') return false;
    try {
      const res = await fetchImpl(VERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, response: token, remoteip: ip || '' }).toString(),
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return false;
      const data = await res.json();
      return data.success === true;
    } catch (_) {
      return false;
    }
  };
}

module.exports = { createCaptchaVerifier, TEST_SITE_KEY, TEST_SECRET };
