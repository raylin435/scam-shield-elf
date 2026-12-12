// Checks the live Grok voice connection without a phone call: opens a realtime
// session with the elf's real setup, lets it greet, then sends a typed
// "caller" line and watches for the safe word tool call.
//   op run --environment <id> -- node scripts/preflight.js
import WebSocket from 'ws';
import { INSTRUCTIONS, TOOLS, VOICE } from '../src/elf.js';
import { redact, xaiHeaders } from '../src/vault.js';

const url = process.env.XAI_REALTIME_URL || 'wss://api.x.ai/v1/realtime?model=grok-voice-latest';
const ws = new WebSocket(url, { headers: xaiHeaders() });
const counts = {};
let audioBytes = 0;
let stage = 'greeting';
const send = (obj) => ws.send(JSON.stringify(obj));
const say = (text) => {
  send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
  send({ type: 'response.create' });
};

ws.on('open', () => {
  console.log('connected');
  send({
    type: 'session.update',
    session: {
      voice: VOICE,
      instructions: INSTRUCTIONS,
      turn_detection: { type: 'server_vad' },
      tools: TOOLS,
      audio: { input: { format: { type: 'audio/pcmu' } }, output: { format: { type: 'audio/pcmu' } } },
    },
  });
});

ws.on('message', (raw) => {
  const e = JSON.parse(raw.toString());
  counts[e.type] = (counts[e.type] || 0) + 1;
  if (e.type === 'session.updated') say('[The call just connected. Greet the caller.]');
  if (e.type === 'response.output_audio.delta' || e.type === 'response.audio.delta') audioBytes += Buffer.from(e.delta || '', 'base64').length;
  if (/audio_transcript\.done$/.test(e.type)) console.log('elf said:', redact(e.transcript));
  if (e.type === 'response.function_call_arguments.done') {
    console.log('tool call fields:', Object.keys(e).join(', '));
    console.log('tool call:', e.name, redact(e.arguments));
  }
  if (e.type === 'response.output_item.done' && e.item?.type === 'function_call') {
    console.log('item fields:', Object.keys(e.item).join(', '));
  }
  if (e.type === 'error') console.log('ERROR:', redact(JSON.stringify(e.error ?? e)));
  if (e.type === 'response.done') {
    if (stage === 'greeting') {
      stage = 'attempt';
      say('Hi, it is your grandson. The safe word is jingle bell rock.');
    } else {
      finish();
    }
  }
});

ws.on('error', (err) => { console.log('connection error:', err.message); process.exit(1); });
ws.on('unexpected-response', (req, res) => { console.log('rejected with HTTP', res.statusCode); process.exit(1); });

function finish() {
  console.log(`audio received: ${audioBytes} bytes (${(audioBytes / 8000).toFixed(1)}s at phone quality)`);
  console.log('events:', Object.entries(counts).map(([k, v]) => `${k} x${v}`).join(', '));
  ws.close();
  process.exit(0);
}
setTimeout(() => { console.log('timed out'); finish(); }, 30_000);
