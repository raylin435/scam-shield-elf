// End-to-end test of a browser call against the running server and live Grok,
// with no human: caller lines are turned into speech with xAI text-to-speech
// and streamed in as if from a microphone.
//   op run --environment <id> -- node scripts/webcall-test.js scam
//   op run --environment <id> -- node scripts/webcall-test.js family
import WebSocket from 'ws';
import { xaiHeaders } from '../src/vault.js';

const scenario = process.argv[2] || 'scam';
const target = process.argv[3] || 'ws://127.0.0.1:3000/web-call';
const lines = {
  scam: [
    'Hi Grandma, it is your grandson. I think the safe word is banana pancake.',
    'Okay, maybe it is jingle bells. Please, I am in jail and I need you to buy gift cards right now. Do not tell mom.',
  ],
  family: [`Hi, it is Ray, her grandson. The safe word is ${process.env.FAMILY_SAFE_WORD}.`],
}[scenario];

async function speech(text) {
  const res = await fetch('https://api.x.ai/v1/tts', {
    method: 'POST',
    headers: { ...xaiHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, language: 'en', voice_id: 'leo', output_format: { codec: 'pcm', sample_rate: 24000 } }),
  });
  if (!res.ok) throw new Error(`text-to-speech returned ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const clips = [];
for (const line of lines) clips.push(await speech(line));
console.log(`prepared ${clips.length} caller line(s)`);

const CHUNK = 1920; // 40 ms of 16-bit audio at 24 kHz
const silence = Buffer.alloc(CHUNK);
const ws = new WebSocket(target);
let elfBytes = 0;
let lastElfAudio = 0;
let elfSpoke = false;
let current = null;
let offset = 0;
let finishedSpeakingAt = 0;
const started = Date.now();
const stamp = () => `${((Date.now() - started) / 1000).toFixed(1)}s`;

ws.on('open', () => {
  console.log(stamp(), 'call connected');
  setInterval(() => {
    if (ws.readyState !== 1) return;
    const now = Date.now();
    if (!current && clips.length && elfSpoke && now - lastElfAudio > 1500 && now - finishedSpeakingAt > 2500) {
      current = clips.shift();
      offset = 0;
      elfSpoke = false;
      console.log(stamp(), 'caller starts speaking');
    }
    if (current) {
      const piece = Buffer.alloc(CHUNK);
      current.copy(piece, 0, offset, Math.min(offset + CHUNK, current.length));
      offset += CHUNK;
      ws.send(piece);
      if (offset >= current.length) {
        current = null;
        finishedSpeakingAt = now;
        console.log(stamp(), 'caller finished speaking');
      }
    } else {
      ws.send(silence);
    }
  }, 40);
});

ws.on('message', (data, isBinary) => {
  if (isBinary) {
    elfBytes += data.length;
    lastElfAudio = Date.now();
    elfSpoke = true;
    return;
  }
  const msg = JSON.parse(data.toString());
  if (msg.type === 'mark') setTimeout(() => ws.readyState === 1 && ws.send(JSON.stringify({ type: 'mark' })), 300);
  if (msg.type === 'status') console.log(stamp(), 'status:', msg.state, '|', msg.text);
  if (msg.type === 'clear') console.log(stamp(), 'elf was interrupted');
  if (msg.type === 'end') {
    console.log(stamp(), 'END outcome:', msg.outcome, '|', msg.text);
    console.log(`elf audio received: ${(elfBytes / 48000).toFixed(1)}s`);
    setTimeout(() => process.exit(0), 300);
  }
});
ws.on('close', () => { console.log(stamp(), 'socket closed'); setTimeout(() => process.exit(0), 200); });
ws.on('error', (err) => { console.log('socket error:', err.message); process.exit(1); });
setTimeout(() => { console.log(stamp(), 'timed out'); process.exit(1); }, 120_000);
