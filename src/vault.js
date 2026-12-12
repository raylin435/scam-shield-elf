// The only file that touches secret values.
// They arrive as environment variables injected by `op run` from a 1Password
// Environment. Nothing here returns a secret to a caller: other modules get
// yes/no answers, redacted text, or the result of an authenticated request.

import crypto from 'node:crypto';

const REQUIRED = ['XAI_API_KEY', 'FAMILY_SAFE_WORD', 'GRANDMA_PHONE'];
const REQUIRED_LIVE = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'];

function need(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

export function assertSecrets({ dryRun }) {
  const names = dryRun ? REQUIRED : [...REQUIRED, ...REQUIRED_LIVE];
  const missing = names.filter((n) => !process.env[n]);
  if (missing.length) {
    throw new Error(
      `Missing ${missing.join(', ')}. Start the server through 1Password:\n` +
        '  op run --environment <environment-id> -- npm start'
    );
  }
}

export function xaiHeaders() {
  return { Authorization: `Bearer ${need('XAI_API_KEY')}` };
}

// ---------- safe word ----------

function tokens(text) {
  const out = [];
  const re = /[A-Za-z0-9']+/g;
  let m;
  while ((m = re.exec(String(text ?? '')))) {
    const word = m[0].toLowerCase().replace(/'/g, '');
    if (word) out.push({ word, start: m.index, end: m.index + m[0].length });
  }
  return out;
}

function distance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const keep = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = keep;
    }
  }
  return row[b.length];
}

// Finds the safe word inside what was said, allowing for small speech-to-text
// slips (about one wrong letter in seven). Returns the token span or null.
function findSafeWord(said) {
  const secret = tokens(need('FAMILY_SAFE_WORD')).map((t) => t.word);
  const target = secret.join('');
  if (!target) return null;
  const tolerance = Math.max(1, Math.floor(target.length * 0.15));
  const words = tokens(said);
  for (const n of [secret.length, secret.length + 1, secret.length - 1]) {
    if (n < 1) continue;
    for (let i = 0; i + n <= words.length; i++) {
      const candidate = words.slice(i, i + n).map((t) => t.word).join('');
      if (Math.abs(candidate.length - target.length) > tolerance) continue;
      if (distance(candidate, target) <= tolerance) return [words[i].start, words[i + n - 1].end];
    }
  }
  return null;
}

export function checkSafeWord(said) {
  return findSafeWord(said) !== null;
}

// Removes the safe word and Grandma's number from any text headed for the
// dashboard or the logs.
export function redact(text) {
  let out = String(text ?? '');
  for (let guard = 0; guard < 5; guard++) {
    const span = findSafeWord(out);
    if (!span) break;
    out = `${out.slice(0, span[0])}[safe word]${out.slice(span[1])}`;
  }
  const digits = (process.env.GRANDMA_PHONE || '').replace(/\D/g, '');
  if (digits.length >= 7) {
    // Match the national number however it is punctuated, with or without the country code.
    const loose = digits.slice(-10).split('').join('[^0-9]{0,2}');
    out = out.replace(new RegExp(loose, 'g'), '[number hidden]');
  }
  return out;
}

// ---------- Twilio ----------

async function twilioCall(callSid, form) {
  const sid = need('TWILIO_ACCOUNT_SID');
  const auth = Buffer.from(`${sid}:${need('TWILIO_AUTH_TOKEN')}`).toString('base64');
  const res = await fetch(
    `https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls/${encodeURIComponent(callSid)}.json`,
    {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(form),
    }
  );
  if (!res.ok) throw new Error(`Twilio returned ${res.status}`);
}

// Hands the caller to Grandma's real phone. The number goes from 1Password to
// Twilio and nowhere else.
export function connectCallerToGrandma(callSid) {
  const twiml = `<Response><Dial answerOnBridge="true">${need('GRANDMA_PHONE')}</Dial></Response>`;
  return twilioCall(callSid, { Twiml: twiml });
}

export function hangUp(callSid) {
  return twilioCall(callSid, { Status: 'completed' });
}

// Points every phone number on the Twilio account at this server's /voice
// webhook. Returns the numbers that were updated.
export async function pointNumbersAt(voiceUrl) {
  const sid = need('TWILIO_ACCOUNT_SID');
  const headers = {
    Authorization: `Basic ${Buffer.from(`${sid}:${need('TWILIO_AUTH_TOKEN')}`).toString('base64')}`,
  };
  const base = `https://api.twilio.com/2010-04-01/Accounts/${sid}/IncomingPhoneNumbers`;
  const list = await fetch(`${base}.json`, { headers });
  if (!list.ok) throw new Error(`Twilio returned ${list.status} when listing numbers`);
  const numbers = (await list.json()).incoming_phone_numbers || [];
  for (const number of numbers) {
    const res = await fetch(`${base}/${number.sid}.json`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ VoiceUrl: voiceUrl, VoiceMethod: 'POST' }),
    });
    if (!res.ok) throw new Error(`Twilio returned ${res.status} when updating a number`);
  }
  return numbers.map((n) => n.phone_number);
}

export function isOurAccount(accountSid) {
  return Boolean(accountSid) && accountSid === process.env.TWILIO_ACCOUNT_SID;
}

// Confirms a webhook really came from Twilio (X-Twilio-Signature).
export function isFromTwilio(url, params, signature) {
  if (!signature) return false;
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url);
  const expected = crypto
    .createHmac('sha1', need('TWILIO_AUTH_TOKEN'))
    .update(Buffer.from(data, 'utf-8'))
    .digest('base64');
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Keep the bearer key inside this module. Never follow a webhook redirect.
export function guardianSender() {
  const url = process.env.GROK_BOT_WEBHOOK_URL;
  const key = process.env.GROK_BOT_WEBHOOK_KEY;
  if (!url || !key) return null;
  try {
    if (new URL(url).origin !== 'https://api2.cursor.sh') return null;
  } catch { return null; }
  return async (incident) => {
    const response = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(incident),
    });
    await response.body?.cancel();
    return response.status === 200;
  };
}
