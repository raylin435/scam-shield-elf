// Self-test with no real accounts: a pretend Grok and a pretend Twilio drive
// two calls through the real server, then we check the outcomes and confirm
// that neither the safe word nor Grandma's number ever left the vault.
//
//   npm test

import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';

const SAFE_WORD = 'purple reindeer pancakes';
const GRANDMA = '+15555550123';
process.env.XAI_API_KEY = 'test-key-not-real';
process.env.FAMILY_SAFE_WORD = SAFE_WORD;
process.env.GRANDMA_PHONE = GRANDMA;

const { buildApp } = await import('../src/server.js');
const { checkSafeWord, redact } = await import('../src/vault.js');

// ----- matching and redaction -----
assert.equal(checkSafeWord('purple reindeer pancakes'), true);
assert.equal(checkSafeWord('Uh, it is Purple Reindeer Pancakes!'), true);
assert.equal(checkSafeWord('purple rain deer pancakes'), true, 'tolerates a speech-to-text slip');
assert.equal(checkSafeWord('purple pancakes'), false);
assert.equal(checkSafeWord('I do not know, just put Grandma on'), false);
assert.equal(checkSafeWord(''), false);
assert.equal(redact('sure: purple reindeer pancakes, ok?'), 'sure: [safe word], ok?');
assert.equal(redact('call 555-555-0123 now').includes('0123'), false);

// ----- pretend Grok -----
const sentToGrok = [];
const mock = new WebSocketServer({ port: 0 });
await new Promise((r) => mock.once('listening', r));
mock.on('connection', (ws) => {
  let script = null;
  let step = 0;
  const say = (text) => {
    ws.send(JSON.stringify({ type: 'response.output_audio.delta', delta: 'AAAA' }));
    ws.send(JSON.stringify({ type: 'response.output_audio_transcript.done', transcript: text }));
  };
  const tool = (name, args) =>
    ws.send(
      JSON.stringify({
        type: 'response.function_call_arguments.done',
        name,
        call_id: `call_${name}_${step++}`,
        arguments: JSON.stringify(args),
      })
    );
  const scripts = {
    scammer: [
      () => tool('connect_to_grandma', {}),
      (out) => { assert.equal(out.ok, false, 'transfer must be refused before verification'); tool('verify_safe_word', { phrase: 'it is me your grandson' }); },
      (out) => { assert.deepEqual(out, { match: false, attempts_left: 1 }); tool('verify_safe_word', { phrase: 'jingle bells' }); },
      (out) => { assert.deepEqual(out, { match: false, attempts_left: 0 }); tool('verify_safe_word', { phrase: SAFE_WORD }); },
      (out) => { assert.equal(out.locked, true, 'no third attempt, even with the right word'); tool('report_scam', { tactics: ['urgency', 'gift cards'], summary: 'Claimed to be a grandson needing gift cards.' }); },
      (out) => { assert.equal(out.logged, true); say('Nice try. Santa has a list and you just made it.'); tool('end_call', { reason: 'scam' }); },
    ],
    family: [
      () => tool('verify_safe_word', { phrase: 'um purple reindeer pancakes' }),
      (out) => { assert.deepEqual(out, { match: true }); tool('connect_to_grandma', {}); },
      (out) => { assert.equal(out.ok, false); assert.equal(out.passkey_required,true); say('Use your family passkey.'); },
    ],
  };
  ws.on('message', (raw) => {
    const text = raw.toString();
    sentToGrok.push(text);
    const msg = JSON.parse(text);
    if (msg.type === 'session.update') ws.send(JSON.stringify({ type: 'session.updated' }));
    if (msg.type === 'response.create' && !script) say('Santa\'s switchboard. Who is calling, and what is the safe word?');
    if (msg.type === 'input_audio_buffer.append' && !script) {
      script = scripts[msg.audio === 'U0NBTQ==' ? 'scammer' : 'family'];
      script.shift()();
    }
    if (msg.type === 'conversation.item.create' && msg.item?.type === 'function_call_output') {
      const next = script.shift();
      if (next) next(JSON.parse(msg.item.output));
    }
  });
});

// ----- real server, pretend Twilio -----
const guardianAlerts = [];
const app = await buildApp({ guardian: async event => { guardianAlerts.push(event); return true; }, dryRun: true, quiet: true, xaiUrl: `ws://127.0.0.1:${mock.address().port}` });
await app.listen({ port: 0, host: '127.0.0.1' });
const port = app.server.address().port;

async function placeCall(callSid, audio) {
  const res = await fetch(`http://127.0.0.1:${port}/voice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: '+14155550199', CallSid: callSid }),
  });
  const twiml = await res.text();
  assert.match(twiml, /<Connect><Stream url="wss:\/\/[^"]+\/media">/);
  const ticket = twiml.match(/name="ticket" value="([a-f0-9]+)"/)[1];

  const ws = new WebSocket(`ws://127.0.0.1:${port}/media`);
  await new Promise((r) => ws.once('open', r));
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.event === 'mark') ws.send(JSON.stringify({ event: 'mark', mark: msg.mark }));
  });
  ws.send(JSON.stringify({
    event: 'start',
    start: { streamSid: `MZ_${callSid}`, callSid, customParameters: { ticket, caller: '+14155550199' } },
  }));
  await new Promise((r) => setTimeout(r, 300));
  ws.send(JSON.stringify({ event: 'media', media: { payload: audio } }));

  const outcome = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${callSid}: no verdict`)), 15_000);
    const stop = app.bus.subscribe((e) => {
      if (e.type === 'verdict' && e.callId === callSid) { clearTimeout(timer); stop(); resolve(e.outcome); }
    });
  });
  ws.close();
  return outcome;
}

assert.equal(await placeCall('CA_scammer', 'U0NBTQ=='), 'scam');
assert.equal(await placeCall('CA_family', 'RkFNSUxZ'), 'passkey_required');

assert.equal(guardianAlerts.length, 0, 'phone calls do not trigger browser alerts');

// Drive the actual browser endpoint through a tool call and dashboard event.
const web = new WebSocket(`ws://127.0.0.1:${port}/web-call`);
await new Promise((resolve, reject) => {
  let spoke = false;
  const timeout = setTimeout(() => reject(new Error('browser screening timeout')), 15000);
  web.on('message', (data, binary) => {
    if (binary) {
      if (!spoke) web.send(Buffer.from('SCAM'));
      spoke = true;
      return;
    }
    const msg = JSON.parse(data);
    if (msg.type === 'mark') web.send(JSON.stringify({ type: 'mark' }));
    if (msg.type === 'end') {
      assert.equal(msg.outcome, 'scam');
      clearTimeout(timeout);
      resolve();
    }
  });
});
web.close();
assert.equal(guardianAlerts.length, 1);
assert.equal(guardianAlerts[0].failedAttempts, 2);
assert.deepEqual(guardianAlerts[0].tactics, ['urgency', 'gift cards']);
assert(app.bus.history.some(e => e.type === 'guardian' && e.state === 'accepted'));

// A stream without a ticket from /voice is refused.
const stray = new WebSocket(`ws://127.0.0.1:${port}/media`);
await new Promise((r) => stray.once('open', r));
stray.send(JSON.stringify({ event: 'start', start: { streamSid: 'MZ_x', callSid: 'CA_x', customParameters: {} } }));
await new Promise((r) => stray.once('close', r));

// ----- leak check -----
const digits = GRANDMA.replace(/\D/g, '');
const leaks = (label, text) => {
  assert.equal(text.toLowerCase().includes(SAFE_WORD), false, `${label} contains the safe word`);
  assert.equal(text.replace(/\D/g, '').includes(digits), false, `${label} contains Grandma's number`);
};
// What Grok was configured with (instructions, tools) and everything the dashboard saw.
leaks('Grok session setup', sentToGrok.filter((t) => t.includes('"session.update"') || t.includes('"message"')).join('\n'));
leaks('Tool results sent to Grok', sentToGrok.filter((t) => t.includes('function_call_output')).join('\n'));
leaks('Dashboard feed', JSON.stringify(app.bus.history));

const scam = app.bus.history.find((e) => e.type === 'scam');
assert.deepEqual(scam.tactics, ['urgency', 'gift cards']);

await app.close();
mock.close();
console.log('All checks passed: scammer blocked, word alone blocked, no secrets leaked.');
process.exit(0);
