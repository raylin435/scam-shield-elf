// A ribbon of dots that moves more when someone is speaking. getSpeaker, if
// given, returns 'elf' or 'caller' so each voice gets its own colours.
const WAVE_COLOURS = {
  default: { main: [59, 110, 255], accent: [239, 68, 68] },
  elf: { main: [52, 199, 109], accent: [239, 68, 68] },
  caller: { main: [140, 170, 255], accent: [255, 255, 255] },
};
window.ElfWave = (canvas, getLevel, getSpeaker) => {
  let colours = WAVE_COLOURS.default;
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
    const target = WAVE_COLOURS[getSpeaker ? getSpeaker() : 'default'] || WAVE_COLOURS.default;
    const blend = (from, to) => from.map((v, i) => v + (to[i] - v) * 0.08);
    colours = { main: blend(colours.main, target.main), accent: blend(colours.accent, target.accent) };
    const rgb = (c) => c.map(Math.round).join(',');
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
          ? `rgba(${rgb(colours.accent)},${0.6 * taper + 0.08})`
          : `rgba(${rgb(colours.main)},${0.8 * taper + 0.08})`;
        ctx.fillRect(x * w, y, 1.6, 1.6);
      }
    }
    requestAnimationFrame(frame);
  }
  frame();
};
