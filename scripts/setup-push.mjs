// יצירת מפתחות VAPID להתראות Push (ללא תלויות). מריצים פעם אחת בטרמוקס.
import { generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const pubFile = path.join(process.cwd(), 'push', 'vapid-public.json');
if (fs.existsSync(pubFile) && !process.argv.includes('--force')) {
  console.log('כבר קיימים מפתחות (push/vapid-public.json). להחלפה: node scripts/setup-push.mjs --force');
  process.exit(0);
}
const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
const pub = publicKey.export({ format: 'jwk' });
const priv = privateKey.export({ format: 'jwk' });
const b64u = (b) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const raw = Buffer.concat([Buffer.from([4]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
fs.mkdirSync(path.dirname(pubFile), { recursive: true });
fs.writeFileSync(pubFile, JSON.stringify({ publicKey: b64u(raw) }, null, 2) + '\n');
const privFile = path.join(os.homedir(), 'vapid-private.txt');
fs.writeFileSync(privFile, priv.d, { mode: 0o600 });
console.log('✓ נוצר push/vapid-public.json');
console.log('✓ המפתח הפרטי נשמר ב: ' + privFile + ' (לא בתוך המאגר)');
