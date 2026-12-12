// Full-screen moments for the projector: lumps of coal rain down when a
// scammer is caught, snow and confetti fall when family gets through.
window.ElfFx = (() => {
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let canvas = null;
  let ctx = null;
  let pieces = [];
  let running = false;

  function ensureCanvas() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:50';
    document.body.appendChild(canvas);
    ctx = canvas.getContext('2d');
    const resize = () => {
      const scale = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = innerWidth * scale;
      canvas.height = innerHeight * scale;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
    };
    resize();
    addEventListener('resize', resize);
  }

  function coalPiece() {
    const size = 9 + Math.random() * 14;
    const points = Array.from({ length: 7 }, (_, i) => {
      const a = (i / 7) * Math.PI * 2;
      const r = size * (0.7 + Math.random() * 0.35);
      return [Math.cos(a) * r, Math.sin(a) * r];
    });
    return {
      x: Math.random() * innerWidth, y: -60 - Math.random() * innerHeight * 0.6,
      vx: (Math.random() - 0.5) * 1.2, vy: 4 + Math.random() * 4, spin: (Math.random() - 0.5) * 0.12,
      angle: Math.random() * 6, gravity: 0.22,
      draw() {
        ctx.fillStyle = '#16181d';
        ctx.beginPath();
        points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,0.35)';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.18)';
        ctx.fillRect(-size * 0.35, -size * 0.4, size * 0.3, size * 0.18);
      },
    };
  }

  function snowPiece() {
    const confetti = Math.random() < 0.35;
    const color = confetti ? ['#e0314b', '#1f8f4e', '#ffd34d'][Math.floor(Math.random() * 3)] : '#ffffff';
    const size = confetti ? 6 + Math.random() * 6 : 3 + Math.random() * 5;
    return {
      x: Math.random() * innerWidth, y: -20 - Math.random() * innerHeight * 0.8,
      vx: (Math.random() - 0.5) * 0.8, vy: 1.4 + Math.random() * 1.8, spin: (Math.random() - 0.5) * 0.2,
      angle: Math.random() * 6, gravity: 0, sway: Math.random() * 6,
      draw() {
        ctx.fillStyle = color;
        if (confetti) ctx.fillRect(-size / 2, -size / 4, size, size / 2);
        else {
          ctx.beginPath();
          ctx.arc(0, 0, size / 2, 0, Math.PI * 2);
          ctx.shadowColor = 'rgba(0,0,0,0.25)';
          ctx.shadowBlur = 3;
          ctx.fill();
          ctx.shadowBlur = 0;
        }
      },
    };
  }

  function frame() {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    pieces = pieces.filter((p) => p.y < innerHeight + 80);
    for (const p of pieces) {
      p.vy += p.gravity;
      p.x += p.vx + (p.sway ? Math.sin((p.y + p.sway * 40) / 40) * 0.6 : 0);
      p.y += p.vy;
      p.angle += p.spin;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.angle);
      p.draw();
      ctx.restore();
    }
    if (pieces.length) requestAnimationFrame(frame);
    else running = false;
  }

  function burst(kind) {
    if (still) return;
    ensureCanvas();
    const make = kind === 'coal' ? coalPiece : snowPiece;
    const count = kind === 'coal' ? 24 : 140;
    for (let i = 0; i < count; i++) pieces.push(make());
    if (!running) {
      running = true;
      requestAnimationFrame(frame);
    }
  }

  // ----- sound -----
  // Browsers only allow audio after a click, so the page calls enableSound()
  // from a button. Until then play() does nothing.
  let audio = null;

  function enableSound() {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    return audio.resume();
  }

  function tone({ freq, start, length, type = 'sine', gain = 0.2, slideTo = null, vibrato = 0 }) {
    const t = audio.currentTime + start;
    const osc = audio.createOscillator();
    const amp = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + length);
    if (vibrato) {
      const lfo = audio.createOscillator();
      const depth = audio.createGain();
      lfo.frequency.value = 6;
      depth.gain.value = vibrato;
      lfo.connect(depth).connect(osc.frequency);
      lfo.start(t);
      lfo.stop(t + length);
    }
    amp.gain.setValueAtTime(0.0001, t);
    amp.gain.exponentialRampToValueAtTime(gain, t + 0.02);
    amp.gain.exponentialRampToValueAtTime(0.0001, t + length);
    osc.connect(amp).connect(audio.destination);
    osc.start(t);
    osc.stop(t + length + 0.05);
  }

  function noise({ start, length, gain = 0.15, band = 7000 }) {
    const t = audio.currentTime + start;
    const buffer = audio.createBuffer(1, Math.ceil(audio.sampleRate * length), audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / data.length) ** 3;
    const src = audio.createBufferSource();
    const filter = audio.createBiquadFilter();
    const amp = audio.createGain();
    src.buffer = buffer;
    filter.type = 'bandpass';
    filter.frequency.value = band;
    amp.gain.value = gain;
    src.connect(filter).connect(amp).connect(audio.destination);
    src.start(t);
  }

  function play(kind) {
    if (!audio || audio.state !== 'running') return;
    if (kind === 'naughty') {
      // Stamp thud, then a sad trombone.
      tone({ freq: 90, start: 0, length: 0.25, type: 'sine', gain: 0.6, slideTo: 40 });
      noise({ start: 0, length: 0.12, gain: 0.4, band: 400 });
      [311, 294, 277].forEach((f, i) => tone({ freq: f, start: 0.35 + i * 0.42, length: 0.4, type: 'sawtooth', gain: 0.09 }));
      tone({ freq: 262, start: 1.61, length: 1.1, type: 'sawtooth', gain: 0.09, slideTo: 247, vibrato: 7 });
    } else if (kind === 'nice') {
      // Sleigh bells and a rising chime.
      for (let i = 0; i < 8; i++) noise({ start: i * 0.11, length: 0.09, gain: 0.12, band: 8000 });
      [1047, 1319, 1568, 2093].forEach((f, i) => tone({ freq: f, start: 0.1 + i * 0.12, length: 0.6, gain: 0.12 }));
    } else if (kind === 'check') {
      tone({ freq: 880, start: 0, length: 0.12, gain: 0.08 });
    }
  }

  return { burst, enableSound, play };
})();
