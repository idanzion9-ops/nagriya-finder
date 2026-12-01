import { notify } from './notify.js';
await notify([{ title: '🔔 בדיקת התראות', message: 'אם אתה רואה את זה – ההתראות מהאפליקציה עובדות!', appUrl: process.env.APP_URL || '' }]);
