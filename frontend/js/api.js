/* Talks to the UdhaarDesk server. Every call returns the JSON reply or throws UDAPI.ApiError.
   A 401 outside the login screens means the session ended: the app shows the login page again. */
(function (root) {
  'use strict';

  class ApiError extends Error {
    constructor(status, data, offline) {
      super((data && data.message) || 'Server mein gadbad hui.');
      this.status = status;
      this.data = data || {};
      this.offline = offline; // true when the server couldn't be reached at all
    }
  }

  async function call(method, path, body, { type } = {}) {
    const init = { method, credentials: 'same-origin', headers: {} };
    if (body instanceof Blob) { init.body = body; init.headers['content-type'] = type || body.type; }
    else if (body !== undefined) { init.body = JSON.stringify(body); init.headers['content-type'] = 'application/json'; }

    let res;
    try { res = await fetch(path, init); }
    catch (_) { throw new ApiError(0, { message: 'Server se connect nahi ho pa raha.' }, true); }

    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch (_) { data = { message: text }; }
    if (!res.ok) {
      if (res.status === 401 && !path.startsWith('/api/auth/')) root.dispatchEvent(new CustomEvent('ud:logged-out'));
      throw new ApiError(res.status, data, false);
    }
    return data;
  }

  root.UDAPI = { call, ApiError };
})(window);
