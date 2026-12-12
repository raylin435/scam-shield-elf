// Renders the elf's greeting in several Grok voices, pitched up the way calls
// are, into voice-samples/<voice>.wav so the team can pick one by ear.
//   op run --environment <id> -- node scripts/voice-audition.js [voice ...]
// Then start the server with ELF_VOICE=<voice> (and optionally ELF_PITCH=1.2 to 1.4).
import { mkdir, writeFile } from 'node:fs/promises';
import { xaiHeaders } from '../src/vault.js';
import { ELF_PITCH, ELF_SPEED, pitchShifter } from '../src/voice.js';

const voices = process.argv.slice(2).length ? process.argv.slice(2) : ['rex', 'leo', 'sal', 'eve', 'ara', 'cosmo', 'lux', 'helix'];
const LINE = "Ooh! Hee hee, you've reached Grandma's line. I'm Jingle, her elf. Who's calling, and what's the family safe word?";
const RATE = 24000;

function wav(pcm) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

await mkdir('voice-samples', { recursive: true });
console.log(`pitch ${ELF_PITCH}, Grok speed ${ELF_SPEED}`);
for (const voice of voices) {
  const res = await fetch('https://api.x.ai/v1/tts', {
    method: 'POST',
    headers: { ...xaiHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: LINE, language: 'en', voice_id: voice, speed: ELF_SPEED, output_format: { codec: 'pcm', sample_rate: RATE } }),
  });
  if (!res.ok) {
    console.log(`${voice}: text-to-speech returned ${res.status}`);
    continue;
  }
  const raw = Buffer.from(await res.arrayBuffer());
  const shifted = Buffer.from(pitchShifter('audio/pcm').push(raw.toString('base64')), 'base64');
  await writeFile(`voice-samples/${voice}.wav`, wav(shifted));
  console.log(`${voice}: voice-samples/${voice}.wav`);
}
