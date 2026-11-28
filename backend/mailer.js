// Sends the login OTP by email (Gmail + app password).
// Without Gmail settings it runs in "dev mode" and prints the OTP in the server window.
const nodemailer = require('nodemailer');

function createMailer({ user, pass, log = console.log, transport }) {
  const devMode = !user || !pass;
  const mail = devMode ? null : (transport || nodemailer.createTransport({ service: 'gmail', auth: { user, pass } }));

  async function sendOtp(to, code, shopName) {
    if (devMode) {
      log([
        '',
        '┌──────────────────────────────────────────────────────┐',
        `│ DEV MODE OTP (Gmail not set up)                      │`,
        `│ For: ${to}`,
        `│ OTP: ${code}   (valid 5 minutes)`,
        '└──────────────────────────────────────────────────────┘',
        '',
      ].join('\n'));
      return;
    }
    await mail.sendMail({
      from: user,
      to,
      subject: `UdhaarDesk login OTP: ${code}`,
      text: `${shopName || 'Dukaan'} ke UdhaarDesk login ka OTP: ${code}\n`
        + 'Ye 5 minute tak chalega. Agar aapne login nahi kiya, to is email ko ignore karein.\n',
    });
  }

  return { devMode, sendOtp };
}

module.exports = { createMailer };
