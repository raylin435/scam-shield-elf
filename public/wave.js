// A ribbon of blue and red dots that moves more when someone is speaking.
window.ElfWave = (canvas, getLevel) => {
  const ctx = canvas.getContext('2d');
  let t = 0;
  let level = 0.15;
  function resize() {
    const box = canvas.getBoundingClientRect();
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, box.width * scale);
    canvas.height = Math.max(1, box.height * scale);
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
  }
  resize();
  window.addEventListener('resize', resize);
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function frame() {
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    level += ((getLevel ? getLevel() : 0.15) - level) * 0.06;
    if (!still) t += 0.01 + level * 0.035;
    const rows = 22;
    const cols = Math.max(48, Math.floor(w / 8));
    for (let r = 0; r < rows; r++) {
      const p = r / (rows - 1);
      const red = r % 7 === 3;
      for (let c = 0; c < cols; c++) {
        const x = c / (cols - 1);
        const taper = Math.sin(Math.PI * x);
        const y =
          h / 2 +
          Math.sin(x * 6.5 + t + p * 1.8) * h * 0.3 * taper * (0.3 + level) * (p - 0.5) * 2 +
          Math.sin(x * 3 - t * 0.7) * h * 0.1 * taper;
        ctx.fillStyle = red
          ? `rgba(239,68,68,${0.6 * taper + 0.08})`
          : `rgba(59,110,255,${0.8 * taper + 0.08})`;
        ctx.fillRect(x * w, y, 1.6, 1.6);
      }
    }
    requestAnimationFrame(frame);
  }
  frame();
};

// Jingle, the elf who answers Grandma's phone. Call ElfFace(container, getMood)
// where getMood() returns idle, listening, suspicious, roast or happy, optionally followed by " talking".
window.ElfFace = (container, getMood) => {
  container.innerHTML = `
  <svg viewBox="0 0 200 222" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Jingle the elf">
    <g data-part="bob">
      <path d="M40 120 L8 92 L44 144 Z" fill="#eebf94"/>
      <path d="M160 120 L192 92 L156 144 Z" fill="#eebf94"/>
      <ellipse cx="100" cy="130" rx="62" ry="60" fill="#f6d2ad"/>
      <path d="M34 100 Q58 18 152 12 Q128 52 168 102 Z" fill="#15a34a"/>
      <path d="M92 20 Q118 44 120 96" stroke="#0f7a37" stroke-width="3" fill="none" opacity=".5"/>
      <rect x="28" y="88" width="146" height="24" rx="12" fill="#ffffff"/>
      <circle cx="154" cy="13" r="12" fill="#ffffff"/>
      <line data-part="browL" x1="60" y1="114" x2="88" y2="114" stroke="#5b3a1e" stroke-width="5" stroke-linecap="round"/>
      <line data-part="browR" x1="112" y1="114" x2="140" y2="114" stroke="#5b3a1e" stroke-width="5" stroke-linecap="round"/>
      <g data-part="eyes">
        <ellipse data-part="eyeL" cx="76" cy="132" rx="9" ry="10" fill="#141414"/>
        <ellipse data-part="eyeR" cx="124" cy="132" rx="9" ry="10" fill="#141414"/>
        <circle data-part="glintL" cx="79" cy="128" r="3" fill="#ffffff"/>
        <circle data-part="glintR" cx="127" cy="128" r="3" fill="#ffffff"/>
      </g>
      <g data-part="grin" display="none" stroke="#141414" stroke-width="5" fill="none" stroke-linecap="round">
        <path d="M65 135 Q76 121 87 135"/>
        <path d="M113 135 Q124 121 135 135"/>
      </g>
      <circle cx="56" cy="152" r="9" fill="#f29c9c" opacity=".65"/>
      <circle cx="144" cy="152" r="9" fill="#f29c9c" opacity=".65"/>
      <ellipse cx="100" cy="147" rx="7" ry="5" fill="#e6a987"/>
      <path data-part="smile" d="M82 164 Q100 178 118 164" stroke="#7a2e2e" stroke-width="5" fill="none" stroke-linecap="round"/>
      <ellipse data-part="mouth" cx="100" cy="168" rx="12" ry="0" fill="#7a2e2e"/>
      <path d="M38 100 Q22 150 58 176" stroke="#d1d5db" stroke-width="4" fill="none" stroke-linecap="round"/>
      <rect x="54" y="170" width="16" height="10" rx="5" fill="#d1d5db"/>
      <path d="M50 186 L66 208 L83 190 L100 212 L117 190 L134 208 L150 186 Q100 204 50 186 Z" fill="#dc2626"/>
    </g>
  </svg>`;
  const part = (name) => container.querySelector(`[data-part="${name}"]`);
  const el = Object.fromEntries(
    ['bob', 'browL', 'browR', 'eyes', 'eyeL', 'eyeR', 'glintL', 'glintR', 'grin', 'smile', 'mouth'].map((n) => [n, part(n)])
  );
  const SMILES = {
    idle: 'M82 164 Q100 178 118 164',
    listening: 'M86 166 Q100 174 114 166',
    suspicious: 'M84 168 L116 166',
    roast: 'M82 166 Q106 178 122 158',
    happy: 'M76 160 Q100 188 124 160',
  };
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let nextBlink = performance.now() + 2500;
  let blinkEnd = 0;

  function frame(now) {
    const state = String(getMood ? getMood() : 'idle');
    const mood = state.split(' ')[0];
    const t = now / 1000;
    const talking = state.includes('talking');
    const narrow = mood === 'suspicious' || mood === 'roast';
    const happy = mood === 'happy';

    if (now > nextBlink) { blinkEnd = now + 130; nextBlink = now + 2200 + Math.random() * 2600; }
    const blinking = now < blinkEnd;
    const eyeRy = blinking ? 1 : narrow ? 4.5 : 10;
    el.eyeL.setAttribute('ry', eyeRy);
    el.eyeR.setAttribute('ry', eyeRy);
    const glint = blinking || narrow ? 'none' : 'inline';
    el.glintL.setAttribute('display', glint);
    el.glintR.setAttribute('display', glint);
    el.eyes.setAttribute('display', happy ? 'none' : 'inline');
    el.grin.setAttribute('display', happy ? 'inline' : 'none');

    // Brows: level when calm, pinched inward when suspicious, raised when happy.
    const outer = narrow ? 108 : happy ? 106 : 114;
    const inner = narrow ? 119 : happy ? 108 : 114;
    el.browL.setAttribute('y1', outer); el.browL.setAttribute('y2', inner);
    el.browR.setAttribute('y1', inner); el.browR.setAttribute('y2', outer);

    if (talking) {
      const open = still ? 6 : 3 + 9 * Math.abs(Math.sin(t * 13) * Math.sin(t * 5.3 + 1));
      el.mouth.setAttribute('ry', open.toFixed(1));
      el.smile.setAttribute('display', 'none');
    } else {
      el.mouth.setAttribute('ry', 0);
      el.smile.setAttribute('display', 'inline');
      el.smile.setAttribute('d', SMILES[mood] || SMILES.idle);
    }
    const bob = still ? 0 : Math.sin(t * (talking ? 6 : 1.6)) * (talking ? 2.2 : 1.4);
    const tilt = narrow ? -4 : happy ? 3 : 0;
    el.bob.setAttribute('transform', `translate(0 ${bob.toFixed(2)}) rotate(${tilt} 100 130)`);
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
};
