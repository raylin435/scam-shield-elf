// Live test of the caller-to-Grandma bridge: a pretend Grandma page waits, a
// synthesised caller gives the safe word, Grandma answers, and each side sends
// a marker that must arrive at the other.
//   op run --environment <id> -- node scripts/bridge-test.js
import WebSocket from 'ws';
import { xaiHeaders } from '../src/vault.js';

const base = process.argv[2] || 'ws://127.0.0.1:3000';
const tts = await fetch('https://api.x.ai/v1/tts', {
  method: 'POST',
  headers: { ...xaiHeaders(), 'Content-Type': 'application/json' },
  body: JSON.stringify({
    text: `Hi, it is Ray, her grandson. The safe word is ${process.env.FAMILY_SAFE_WORD}.`,
    language: 'en', voice_id: 'leo', output_format: { codec: 'pcm', sample_rate: 24000 },
  }),
});
const clip = Buffer.from(await tts.arrayBuffer());
const CHUNK = 1920;
const fromGrandma = Buffer.alloc(CHUNK, 0x11);
const fromCaller = Buffer.alloc(CHUNK, 0x22);
const result = { rang: false, bridged: false, callerHeardGrandma: false, grandmaHeardCaller: false };
const done = () => { console.log(JSON.stringify(result)); process.exit(Object.values(result).every(Boolean) ? 0 : 1); };

const grandma = new WebSocket(`${base}/grandma-line`);
grandma.on('message', (data, isBinary) => {
  if (isBinary) { if (Buffer.compare(data, fromCaller) === 0) result.grandmaHeardCaller = true; return; }
  const msg = JSON.parse(data.toString());
  if (msg.type === 'ring') {
    result.rang = true;
    setTimeout(() => grandma.send(JSON.stringify({ type: 'answer' })), 500);
    setTimeout(() => grandma.send(fromGrandma), 1500);
  }
});
await new Promise((r) => grandma.once('open', r));

const caller = new WebSocket(`${base}/web-call`);
let offset = 0, elfSpoke = false, lastElf = 0, speakingStarted = false;
caller.on('open', () => {
  setInterval(() => {
    if (caller.readyState !== 1) return;
    if (result.bridged) { caller.send(fromCaller); return; }
    if (!speakingStarted && elfSpoke && Date.now() - lastElf > 1500) speakingStarted = true;
    if (speakingStarted && offset < clip.length) {
      const piece = Buffer.alloc(CHUNK);
      clip.copy(piece, 0, offset, Math.min(offset + CHUNK, clip.length));
      offset += CHUNK;
      caller.send(piece);
    } else caller.send(Buffer.alloc(CHUNK));
  }, 40);
});
caller.on('message', (data, isBinary) => {
  if (isBinary) {
    if (result.bridged && Buffer.compare(data, fromGrandma) === 0) result.callerHeardGrandma = true;
    else { elfSpoke = true; lastElf = Date.now(); }
    if (result.callerHeardGrandma && result.grandmaHeardCaller) done();
    return;
  }
  const msg = JSON.parse(data.toString());
  if (msg.type === 'mark') setTimeout(() => caller.send(JSON.stringify({ type: 'mark' })), 300);
  if (msg.type === 'status') { console.log('caller status:', msg.state); if (msg.state === 'bridged') result.bridged = true; }
  if (msg.type === 'end') { console.log('caller end:', msg.outcome, msg.text); done(); }
});
setInterval(() => { if (result.callerHeardGrandma && result.grandmaHeardCaller) done(); }, 200);
setTimeout(() => { console.log('timed out'); done(); }, 60_000);
