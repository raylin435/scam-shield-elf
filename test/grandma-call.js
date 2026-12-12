// Browser calls to Grandma's /grandma page, through the real server with a
// pretend Grok: a verified caller rings Grandma, she answers and audio flows
// both ways; with her phone off, or unanswered, the caller is told so.
//
//   node test/grandma-call.js

import assert from 'node:assert/strict';
import { WebSocket, WebSocketServer } from 'ws';

process.env.XAI_API_KEY = 'test-key-not-real';
process.env.FAMILY_SAFE_WORD = 'purple reindeer pancakes';
process.env.GRANDMA_PHONE = '+15555550123';
process.env.RING_MS = '1500';

const { buildApp } = await import('../src/server.js');

// ----- pretend Grok: greets, hears the right safe word, says goodbye -----
const sessions = [];
const grok = new WebSocketServer({ port: 0 });
await new Promise((r) => grok.once('listening', r));
grok.on('connection', (ws) => {
  let asked = false;
  const say = (text) => {
    ws.send(JSON.stringify({ type: 'response.output_audio.delta', delta: Buffer.alloc(4800).toString('base64') }));
    ws.send(JSON.stringify({ type: 'response.output_audio_transcript.done', transcript: text }));
  };
  ws.on('message', (raw) => {
    const msg = JSON.parse(raw.toString());
    if (msg.type === 'session.update') {
      sessions.push(msg.session);
      ws.send(JSON.stringify({ type: 'session.updated' }));
    }
    if (msg.type === 'response.create' && !asked) say('Who is calling, and what is the safe word?');
    if (msg.type === 'input_audio_buffer.append' && !asked) {
      asked = true;
      ws.send(JSON.stringify({
        type: 'response.function_call_arguments.done',
        name: 'verify_safe_word',
        call_id: 'call_1',
        arguments: JSON.stringify({ phrase: 'purple reindeer pancakes' }),
      }));
    }
    if (msg.type === 'conversation.item.create' && msg.item?.type === 'function_call_output') {
      say('Putting you through to Grandma now.');
    }
  });
});

const app = await buildApp({ quiet: true, xaiUrl: `ws://127.0.0.1:${grok.address().port}` });
await app.listen({ port: 0, host: '127.0.0.1' });
const base = `ws://127.0.0.1:${app.server.address().port}`;

// A socket that records what it receives and can wait for a message.
async function open(path) {
  const ws = new WebSocket(base + path);
  ws.got = [];
  ws.audio = [];
  ws.waiters = [];
  ws.on('message', (data, isBinary) => {
    if (isBinary) ws.audio.push(Buffer.from(data));
    else ws.got.push(JSON.parse(data.toString()));
    ws.waiters = ws.waiters.filter((w) => !w());
  });
  await new Promise((r) => ws.once('open', r));
  return ws;
}
function waitFor(ws, test, label, ms = 8000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), ms);
    const check = () => {
      const hit = test === 'audio' ? (ws.audio.length ? true : null) : ws.got.find(test);
      if (hit) { clearTimeout(timer); resolve(hit); return true; }
      return false;
    };
    if (!check()) ws.waiters.push(check);
  });
}
// The caller's page answers "mark" once queued audio has played, and talks.
async function caller() {
  const ws = await open('/web-call');
  ws.on('message', (data, isBinary) => {
    if (!isBinary && JSON.parse(data.toString()).type === 'mark') ws.send(JSON.stringify({ type: 'mark' }));
  });
  await waitFor(ws, 'audio', 'the elf greeting');
  ws.send(Buffer.alloc(1920, 1)); // the caller speaks
  return ws;
}

// ----- 1. Grandma online: rings, she answers, audio both ways -----
const grandma = await open('/grandma-line');
const call = await caller();
await waitFor(grandma, (m) => m.type === 'ring', 'Grandma to ring');
await waitFor(call, (m) => m.type === 'status' && m.state === 'ringing', 'caller to hear ringing');
grandma.send(JSON.stringify({ type: 'answer' }));
await waitFor(call, (m) => m.type === 'status' && m.state === 'bridged', 'caller to be bridged');

grandma.audio.length = 0;
call.audio.length = 0;
call.send(Buffer.from('hello grandma'));
grandma.send(Buffer.from('hello dear'));
await waitFor(grandma, 'audio', "caller's voice at Grandma");
await waitFor(call, 'audio', "Grandma's voice at the caller");
assert.equal(grandma.audio[0].toString(), 'hello grandma');
assert.equal(call.audio[0].toString(), 'hello dear');

assert.equal(sessions[0].audio.output.speed < 1, true, 'Grok is asked to speak slower for the pitch shift');

grandma.send(JSON.stringify({ type: 'hangup' }));
await waitFor(call, (m) => m.type === 'end', 'caller to be told Grandma hung up');
call.close();
grandma.close();

// ----- 2. Grandma's phone off: the caller is told, the dashboard warned -----
await new Promise((r) => setTimeout(r, 200));
const lonely = await caller();
const off = await waitFor(lonely, (m) => m.type === 'end', 'caller to be told the phone is off');
assert.match(off.text, /switched off/);
assert.ok(app.bus.history.some((e) => e.type === 'error' && /Grandma's phone is off/.test(e.message)));
lonely.close();

// ----- 3. Grandma does not answer: missed call after the ring timeout -----
const busyGrandma = await open('/grandma-line');
const ignored = await caller();
await waitFor(busyGrandma, (m) => m.type === 'ring', 'Grandma to ring');
const missed = await waitFor(ignored, (m) => m.type === 'end', 'caller to be told she did not pick up');
assert.match(missed.text, /did not pick up/);
await waitFor(busyGrandma, (m) => m.type === 'idle', "Grandma's page to stop ringing");
ignored.close();
busyGrandma.close();

await app.close();
grok.close();
console.log('All checks passed: Grandma rings, answers and talks; phone off and missed calls are reported.');
process.exit(0);
