// Microphone capture and speaker playback for browser calls.
// Audio travels as 16-bit PCM at 24 kHz in both directions.
window.ElfAudio = (() => {
  const RATE = 24000;
  const CHUNK = 960; // 40 ms
  const WORKLET = `
    class Capture extends AudioWorkletProcessor {
      process(inputs) {
        const channel = inputs[0][0];
        if (channel) this.port.postMessage(channel.slice(0));
        return true;
      }
    }
    registerProcessor('capture', Capture);`;

  async function start(onMicChunk) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    let ctx;
    try {
      ctx = new Ctx({ sampleRate: RATE });
    } catch {
      ctx = new Ctx();
    }
    await ctx.resume();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    const moduleUrl = URL.createObjectURL(new Blob([WORKLET], { type: 'application/javascript' }));
    await ctx.audioWorklet.addModule(moduleUrl);
    const source = ctx.createMediaStreamSource(stream);
    const capture = new AudioWorkletNode(ctx, 'capture');
    const silent = ctx.createGain();
    silent.gain.value = 0;
    source.connect(capture);
    capture.connect(silent);
    silent.connect(ctx.destination);

    let muted = false;
    let live = false; // true on a person-to-person call, where low delay matters
    let nextTime = 0;
    let carry = null;
    const playing = new Set();
    const remainingMs = () => Math.max(0, (nextTime - ctx.currentTime) * 1000);

    // While the other side is audibly speaking we send silence, so a
    // speakerphone does not feed their voice back to them. Quiet audio (a
    // silent line, room hiss) does not close the gate. ?duplex=1 turns it off.
    const gate = !new URLSearchParams(location.search).has('duplex');
    const LOUD = 0.02;
    let loudUntil = 0; // on the audio clock: when the last audible chunk ends
    const speaking = () => ctx.currentTime < loudUntil + 0.25;

    const ratio = ctx.sampleRate / RATE;
    let pending = new Float32Array(0);
    capture.port.onmessage = (event) => {
      const merged = new Float32Array(pending.length + event.data.length);
      merged.set(pending);
      merged.set(event.data, pending.length);
      pending = merged;
      const needed = Math.ceil(CHUNK * ratio) + 1;
      while (pending.length >= needed) {
        const out = new Int16Array(CHUNK);
        const silence = muted || (gate && speaking());
        if (!silence) {
          for (let i = 0; i < CHUNK; i++) {
            const p = i * ratio;
            const j = Math.floor(p);
            const sample = pending[j] * (1 - (p - j)) + pending[j + 1] * (p - j);
            out[i] = Math.max(-1, Math.min(1, sample)) * 32767;
          }
        }
        pending = pending.slice(Math.round(CHUNK * ratio));
        onMicChunk(out.buffer);
      }
    };

    function play(arrayBuffer) {
      let bytes = new Uint8Array(arrayBuffer);
      if (carry) {
        const joined = new Uint8Array(carry.length + bytes.length);
        joined.set(carry);
        joined.set(bytes, carry.length);
        bytes = joined;
        carry = null;
      }
      if (bytes.length % 2) {
        carry = bytes.slice(bytes.length - 1);
        bytes = bytes.slice(0, bytes.length - 1);
      }
      if (!bytes.length) return;
      const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
      const buffer = ctx.createBuffer(1, pcm.length, RATE);
      const channel = buffer.getChannelData(0);
      // On a live call, drop a chunk rather than let playback fall far behind.
      if (live && nextTime > ctx.currentTime + 0.4) return;
      let energy = 0;
      for (let i = 0; i < pcm.length; i++) {
        channel[i] = pcm[i] / 32768;
        energy += channel[i] * channel[i];
      }
      const node = ctx.createBufferSource();
      node.buffer = buffer;
      node.connect(ctx.destination);
      if (nextTime < ctx.currentTime + 0.06) nextTime = ctx.currentTime + 0.06;
      node.start(nextTime);
      nextTime += buffer.duration;
      if (Math.sqrt(energy / pcm.length) > LOUD) loudUntil = nextTime;
      playing.add(node);
      node.onended = () => playing.delete(node);
    }

    function clear() {
      playing.forEach((node) => {
        try {
          node.stop();
        } catch {}
      });
      playing.clear();
      nextTime = 0;
      loudUntil = 0;
      carry = null;
    }

    function beep(frequency, seconds) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = frequency;
      gain.gain.value = 0.15;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + seconds);
    }

    function stop() {
      clear();
      stream.getTracks().forEach((track) => track.stop());
      ctx.close();
    }

    return {
      play, clear, remainingMs, speaking, beep, stop,
      setMuted: (value) => (muted = value),
      setLive: (value) => (live = value),
    };
  }

  return { start };
})();
