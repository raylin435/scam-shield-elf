// One call: relays audio between the caller's line (a Twilio phone call or a
// browser call) and Grok's realtime voice session, and runs the tools Grok
// asks for.
//
// A "line" is how we reach the caller:
//   format          audio format Grok should use on this line
//   sendAudio(b64)  play audio to the caller
//   clear()         drop audio that is queued but not yet played
//   whenPlayed(fn)  call fn once everything sent so far has been heard
//   transfer()      hand the caller to Grandma
//   hangUp(outcome) end the call

import WebSocket from 'ws';
import { INSTRUCTIONS, TOOLS, VOICE } from './elf.js';
import { checkSafeWord, redact, xaiHeaders } from './vault.js';
import { ELF_PITCH, ELF_SPEED, pitchShifter } from './voice.js';

const MAX_ATTEMPTS = 2;
const MAX_CALL_MS = 150_000;
// A roast shorter than this is sent back once: Grok likes to hang up after one line.
const MIN_ROAST_WORDS = 40;
const ROAST_NOW =
  'Roast them now: twenty to thirty seconds, at least six sentences, rated R, about what they actually said on this call. ' +
  'Call end_call only after the whole roast.';

export class Call {
  constructor({ line, callId, caller, bus, xaiUrl }) {
    Object.assign(this, { line, callId, caller, bus, xaiUrl });
    this.verified = false;
    this.attempts = 0;
    this.reported = false;
    this.roastWords = 0; // words the elf has said since report_scam
    this.roastRefused = false;
    this.handled = new Set();
    this.final = null;
    this.lastAudioAt = 0;
    this.closed = false;
    this.voice = pitchShifter(line.format.type);
  }

  emit(type, data = {}) {
    this.bus.publish({ type, callId: this.callId, ...data });
  }

  start() {
    this.emit('call_start', { caller: this.caller });
    this.grok = new WebSocket(this.xaiUrl, { headers: xaiHeaders() });
    this.grok.on('open', () => {
      const session = {
        voice: VOICE,
        instructions: INSTRUCTIONS,
        turn_detection: { type: 'server_vad' },
        tools: TOOLS,
        audio: {
          input: { format: this.line.format },
          output: { format: this.line.format },
        },
      };
      if (ELF_PITCH > 1) session.audio.output.speed = ELF_SPEED;
      if (process.env.XAI_TRANSCRIBE_MODEL) {
        session.audio.input.transcription = { model: process.env.XAI_TRANSCRIBE_MODEL };
      }
      this.toGrok({ type: 'session.update', session });
      this.greetTimer = setTimeout(() => this.greet(), 1500);
    });
    this.grok.on('message', (raw) => {
      let event;
      try {
        event = JSON.parse(raw.toString());
      } catch {
        return;
      }
      this.onGrok(event).catch((err) => console.error('[call] handler error:', err.message));
    });
    this.grok.on('error', (err) => {
      console.error('[grok] connection error:', err.message);
      this.emit('error', { message: 'Grok voice connection failed' });
    });
    this.grok.on('close', () => this.close());
    this.capTimer = setTimeout(() => this.finish('hangup', 'time limit'), MAX_CALL_MS);
    this.tick = setInterval(() => this.checkFinal(), 300);
  }

  greet() {
    if (this.greeted) return;
    this.greeted = true;
    clearTimeout(this.greetTimer);
    this.toGrok({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: '[The call just connected. Greet the caller.]' }],
      },
    });
    this.toGrok({ type: 'response.create' });
  }

  toGrok(obj) {
    if (this.grok?.readyState === WebSocket.OPEN) this.grok.send(JSON.stringify(obj));
  }

  // ----- from the caller -----

  onCallerAudio(base64) {
    if (this.greeted && !this.closed) this.toGrok({ type: 'input_audio_buffer.append', audio: base64 });
  }

  // ----- from Grok -----

  async onGrok(event) {
    switch (event.type) {
      case 'session.updated':
        this.greet();
        break;
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        if (!event.delta) break;
        this.lastAudioAt = Date.now();
        if (this.final) this.final.heardAudio = true;
        {
          const audio = this.voice.push(event.delta);
          if (audio) this.line.sendAudio(audio);
        }
        break;
      case 'input_audio_buffer.speech_started':
        // Caller started talking: drop whatever the elf still had queued.
        if (!this.final) {
          this.line.clear();
          this.voice.reset();
        }
        break;
      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done':
        if (event.transcript) {
          if (this.reported) this.roastWords += event.transcript.split(/\s+/).filter(Boolean).length;
          this.emit('line', { who: 'elf', text: redact(event.transcript) });
        }
        break;
      case 'conversation.item.input_audio_transcription.completed':
        if (event.transcript) this.emit('line', { who: 'caller', text: redact(event.transcript) });
        break;
      case 'response.function_call_arguments.done':
        await this.onTool(event.name, event.call_id, event.arguments);
        break;
      case 'response.output_item.done':
        if (event.item?.type === 'function_call') {
          await this.onTool(event.item.name, event.item.call_id, event.item.arguments);
        }
        break;
      case 'error':
        console.error('[grok] error event:', redact(JSON.stringify(event.error ?? event)));
        break;
    }
  }

  async onTool(name, callId, rawArgs) {
    if (!name || !callId || this.handled.has(callId)) return;
    this.handled.add(callId);
    let args = {};
    try {
      args = rawArgs ? JSON.parse(rawArgs) : {};
    } catch {
      args = {};
    }
    const { result, speak } = this.runTool(name, args);
    this.toGrok({
      type: 'conversation.item.create',
      item: { type: 'function_call_output', call_id: callId, output: JSON.stringify(result) },
    });
    if (speak) this.toGrok({ type: 'response.create' });
  }

  runTool(name, args) {
    switch (name) {
      case 'verify_safe_word': {
        if (this.verified) return { result: { match: true }, speak: true };
        if (this.attempts >= MAX_ATTEMPTS) {
          return { result: { match: false, attempts_left: 0, locked: true }, speak: true };
        }
        this.attempts += 1;
        const match = checkSafeWord(args.phrase);
        const left = MAX_ATTEMPTS - this.attempts;
        this.emit('verify', { match, attempt: this.attempts, attemptsLeft: left });
        if (match) {
          // The server connects a verified caller itself, so the transfer does
          // not depend on Grok remembering to call connect_to_grandma.
          this.verified = true;
          this.finish('transfer', 'safe word verified');
        }
        return { result: match ? { match: true } : { match: false, attempts_left: left }, speak: true };
      }
      case 'connect_to_grandma': {
        if (!this.verified) {
          this.emit('blocked', { reason: 'Transfer refused: safe word not verified' });
          return { result: { ok: false, error: 'Safe word has not been verified on this call.' }, speak: true };
        }
        this.finish('transfer', 'safe word verified');
        return { result: { ok: true }, speak: true };
      }
      case 'report_scam': {
        this.reported = true;
        this.emit('scam', {
          tactics: (Array.isArray(args.tactics) ? args.tactics : []).map((t) => redact(t)).slice(0, 6),
          summary: redact(args.summary || ''),
          caller: this.caller,
        });
        return { result: { logged: true, next: ROAST_NOW }, speak: true };
      }
      case 'end_call': {
        // Grok tends to hang up after one line of roast. Send it back once.
        if (this.reported && this.roastWords < MIN_ROAST_WORDS && !this.roastRefused) {
          this.roastRefused = true;
          return { result: { ok: false, error: `Not yet. ${ROAST_NOW}` }, speak: true };
        }
        this.finish('hangup', redact(args.reason || 'screening finished'));
        return { result: { ok: true }, speak: false };
      }
      default:
        return { result: { error: `Unknown tool ${name}` }, speak: true };
    }
  }

  // ----- ending the call once the elf has finished speaking -----

  finish(action, reason) {
    if (this.final) return;
    this.final = { action, reason, since: Date.now(), heardAudio: false, waiting: false, done: false };
  }

  checkFinal() {
    const f = this.final;
    if (!f || f.waiting) return;
    const now = Date.now();
    const quiet = f.heardAudio && now - this.lastAudioAt > 1200;
    const waitedLongEnough = now - f.since > 3500;
    if (!quiet && !waitedLongEnough) return;
    f.waiting = true;
    this.line.whenPlayed(() => this.runFinal());
    // Fallback only: the line normally reports when queued audio has played. Grok
    // streams faster than real time, so a long roast can still be queued here.
    this.finalTimer = setTimeout(() => this.runFinal(), 60_000);
  }

  async runFinal() {
    const f = this.final;
    if (!f || f.done) return;
    f.done = true;
    clearTimeout(this.finalTimer);
    const outcome = f.action === 'transfer' ? 'connected' : this.reported ? 'scam' : 'declined';
    try {
      if (f.action === 'transfer') await this.line.transfer();
      else await this.line.hangUp(outcome);
      this.emit('verdict', { outcome, reason: f.reason });
    } catch (err) {
      console.error('[line] could not finish the call:', err.message);
      this.emit('error', { message: 'Could not finish the call' });
    }
    this.close();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.greetTimer);
    clearTimeout(this.capTimer);
    clearTimeout(this.finalTimer);
    clearInterval(this.tick);
    try {
      this.grok?.close();
    } catch {}
    this.emit('call_end');
  }
}

export function maskNumber(number) {
  const digits = String(number || '').replace(/\D/g, '');
  return digits.length >= 4 ? `•••• ${digits.slice(-4)}` : 'unknown';
}
