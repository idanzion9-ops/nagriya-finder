// שליחת התראות Push ישירות לאפליקציה המותקנת (ואופציונלית גם לטלגרם)
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import webpush from 'web-push';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUBS_FILE = path.join(ROOT, 'push', 'subscriptions.json');
const PUB_FILE = path.join(ROOT, 'push', 'vapid-public.json');
const VAPID_PRIVATE = process.env.VAPID_PRIVATE_KEY;
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TG_CHAT = process.env.TELEGRAM_CHAT_ID;

async function readJson(p, fb) {
  try { return JSON.parse(await fs.readFile(p, 'utf8')); } catch { return fb; }
}

export async function notify(msgs) {
  if (!msgs.length) return;
  await sendPush(msgs);
  if (TG_TOKEN && TG_CHAT) await sendTelegram(msgs);
}

async function sendPush(msgs) {
  const pub = (await readJson(PUB_FILE, {})).publicKey;
  const data = await readJson(SUBS_FILE, { subscriptions: [] });
  if (!VAPID_PRIVATE || !pub) { console.log('Push: חסרים מפתחות VAPID – דילוג'); return; }
  if (!data.subscriptions.length) { console.log('Push: אין מכשירים רשומים – דילוג'); return; }
  webpush.setVapidDetails('mailto:nagriya-finder@users.noreply.github.com', pub, VAPID_PRIVATE.trim());
  const dead = new Set();
  for (const m of msgs) {
    const payload = JSON.stringify({ title: m.title, body: m.message, url: m.appUrl || m.click || '', listingUrl: m.click || '', tag: m.tag || undefined });
    for (const s of data.subscriptions) {
      if (dead.has(s.endpoint)) continue;
      try {
        await webpush.sendNotification(s, payload, { TTL: 60 * 60 * 24, urgency: 'high' });
      } catch (e) {
        console.log('Push error', e.statusCode, e.body || e.message);
        if (e.statusCode === 404 || e.statusCode === 410) dead.add(s.endpoint);
      }
    }
  }
  console.log(`Push: נשלחו ${msgs.length} התראות ל-${data.subscriptions.length - dead.size} מכשירים`);
  if (dead.size) {
    data.subscriptions = data.subscriptions.filter((s) => !dead.has(s.endpoint));
    await fs.writeFile(SUBS_FILE, JSON.stringify(data, null, 2) + '\n');
    console.log(`Push: הוסרו ${dead.size} מכשירים שכבר לא פעילים`);
  }
}

async function sendTelegram(msgs) {
  const esc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  for (const m of msgs) {
    try {
      const text = `<b>${esc(m.title)}</b>\n${esc(m.message)}${m.click ? `\n<a href="${m.click}">פתח מודעה</a>` : ''}`;
      await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: TG_CHAT, text, parse_mode: 'HTML' }),
      });
    } catch (e) { console.log('telegram error', e.message); }
  }
}
