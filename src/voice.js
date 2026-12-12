// Makes the elf sound like an elf. Grok is asked to speak more slowly
// (audio.output.speed = 1 / ELF_PITCH) and we play its audio back faster by the
// same factor. The two cancel out for pace, so the voice comes out higher at a
// normal speaking speed. ELF_PITCH=1 turns this off.

const MIN_SPEED = 0.7; // lowest audio.output.speed Grok accepts

export const ELF_PITCH = Math.min(Math.max(Number(process.env.ELF_PITCH) || 1.3, 1), 1 / MIN_SPEED);
export const ELF_SPEED = Number((1 / ELF_PITCH).toFixed(3));

// ----- G.711 mu-law, the phone line's audio format -----

function ulawDecode(byte) {
  const u = ~byte & 0xff;
  const t = (((u & 0x0f) << 3) + 0x84) << ((u & 0x70) >> 4);
  return u & 0x80 ? 0x84 - t : t - 0x84;
}

function ulawEncode(sample) {
  const sign = sample < 0 ? 0x80 : 0;
  let s = Math.min(Math.abs(sample), 32635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  const mantissa = (s >> (exponent + 3)) & 0x0f;
  return ~(sign | (exponent << 4) | mantissa) & 0xff;
}

// ----- low-pass filter, so raising the pitch does not fold high frequencies back as hiss -----

function lowPassKernel(cutoff, taps = 31) {
  const mid = (taps - 1) / 2;
  const kernel = [];
  for (let n = 0; n < taps; n++) {
    const x = n - mid;
    const sinc = x === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * x) / (Math.PI * x);
    const window = 0.54 - 0.46 * Math.cos((2 * Math.PI * n) / (taps - 1));
    kernel.push(sinc * window);
  }
  const sum = kernel.reduce((a, b) => a + b, 0);
  return kernel.map((k) => k / sum);
}

// Returns { push(base64) -> base64, reset() } for one stream of Grok audio.
// format is the line's audio type: 'audio/pcmu' (8-bit mu-law) or 'audio/pcm' (16-bit little-endian).
export function pitchShifter(format, factor = ELF_PITCH) {
  if (factor <= 1) return { push: (b64) => b64, reset() {} };
  const ulaw = format === 'audio/pcmu';
  const kernel = lowPassKernel((0.5 / factor) * 0.9);
  let history = new Array(kernel.length - 1).fill(0); // raw samples before this chunk
  let filtered = []; // filtered samples not yet resampled
  let position = 0; // fractional read position in `filtered`
  let oddByte = null; // a 16-bit sample split across two chunks

  function decode(bytes) {
    if (ulaw) return Array.from(bytes, ulawDecode);
    if (oddByte !== null) {
      bytes = Buffer.concat([Buffer.from([oddByte]), bytes]);
      oddByte = null;
    }
    if (bytes.length % 2) {
      oddByte = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    const out = new Array(bytes.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(i * 2);
    return out;
  }

  function encode(samples) {
    if (ulaw) return Buffer.from(samples.map(ulawEncode));
    const out = Buffer.alloc(samples.length * 2);
    samples.forEach((s, i) => out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s))), i * 2));
    return out;
  }

  return {
    push(base64) {
      const raw = decode(Buffer.from(base64, 'base64'));
      const input = history.concat(raw);
      for (let i = history.length; i < input.length; i++) {
        let acc = 0;
        for (let k = 0; k < kernel.length; k++) acc += kernel[k] * input[i - k];
        filtered.push(acc);
      }
      history = input.slice(input.length - history.length);

      const out = [];
      while (position + 1 < filtered.length) {
        const j = Math.floor(position);
        const frac = position - j;
        out.push(filtered[j] * (1 - frac) + filtered[j + 1] * frac);
        position += factor;
      }
      const used = Math.floor(position);
      filtered = filtered.slice(used);
      position -= used;
      return out.length ? encode(out).toString('base64') : '';
    },
    // Called when queued audio is dropped (the caller talked over the elf).
    reset() {
      history = history.fill(0);
      filtered = [];
      position = 0;
      oddByte = null;
    },
  };
}
