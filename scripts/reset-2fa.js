'use strict';
// Nødplan: slå tofaktor fra for en bruger, hvis telefon og gendannelseskoder er mistet.
// Kør mens serveren står stille:  node scripts/reset-2fa.js <email> [datamappe]
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const email = (process.argv[2] || '').toLowerCase();
const dir = process.argv[3] || process.env.DATA_DIR || path.join(__dirname, '..', 'data');
if (!email) { console.error('Brug: node scripts/reset-2fa.js <email> [datamappe]'); process.exit(1); }
const db = new DatabaseSync(path.join(dir, 'musicquiz.db'));
const r = db.prepare("UPDATE users SET totp_on = 0, totp_secret = '', totp_step = 0, recovery = '[]' WHERE email = ?").run(email);
db.prepare('DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = ?)').run(email);
console.log(r.changes ? `Tofaktor slået fra for ${email}.` : 'Ingen bruger med den adresse.');
db.close();
