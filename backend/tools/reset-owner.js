// Recovery when the owner can't get into their email any more:  npm run reset-owner
// Removes the owner email, all logins and OTPs. The khata (customers, entries) stays.
// Then `npm start` prints a new setup code and the owner sets up again with a new email.
const path = require('node:path');
const { openDb } = require('../db');

function resetOwner(db) {
  db.exec('BEGIN');
  try {
    db.prepare('UPDATE shop SET owner_email = NULL, owner_verified = 0 WHERE id = 1').run();
    db.prepare('DELETE FROM sessions').run();
    db.prepare('DELETE FROM otps').run();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

if (require.main === module) {
  const i = process.argv.indexOf('--db');
  const file = path.resolve(i > 0 ? process.argv[i + 1] : path.join(__dirname, '..', 'data', 'udhaardesk.db'));
  const db = openDb(file);
  resetOwner(db);
  db.close();
  console.log(`Owner login hata diya (${file}). Khata safe hai.\nAb "npm start" chalao: server window mein naya setup code dikhega.`);
}

module.exports = { resetOwner };
