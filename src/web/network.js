// A living picture of the notes: every node is a note and every line a link. Notes fire, and the signal
// travels along their links to the next ones. The faint nodes behind them are only decoration.

const MINT = '143 229 180';
const randomFrom = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** Drawn once and reused, because blurring every frame would be slow. */
function sprite(stops) {
  const image = document.createElement('canvas');
  image.width = image.height = 128;
  const g = image.getContext('2d');
  const fade = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, color] of stops) fade.addColorStop(at, color);
  g.fillStyle = fade;
  g.fillRect(0, 0, 128, 128);
  return image;
}

export function createNetwork(canvas, label, onopen) {
  const g = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const glow = sprite([[0, `rgb(${MINT} / 0.55)`], [0.25, `rgb(${MINT} / 0.2)`], [0.6, `rgb(${MINT} / 0.045)`], [1, `rgb(${MINT} / 0)`]]);
  const core = sprite([[0, '#ffffff'], [0.5, '#e3faec'], [0.82, '#a9ebc4'], [0.93, `rgb(${MINT} / 0.9)`], [1, `rgb(${MINT} / 0)`]]);
  let nodes = [];
  let edges = [];
  let dust = [];
  let pulses = [];
  let width = 0;
  let height = 0;
  let wide = true;
  let hover;
  let pointer;
  let last = 0;
  let next = 0;
  let running;

  /** Linked notes pull together, all others push apart, inside the free part of the picture. */
  function arrange() {
    const random = randomFrom(17);
    const box = wide ? { x: width * 0.42, y: height * 0.09, w: width * 0.52, h: height * 0.8 } : { x: width * 0.07, y: height * 0.09, w: width * 0.86, h: height * 0.55 };
    // Laid out freely in a round space first, then fitted to the picture.
    nodes.forEach((n, i) => { const a = i * 2.39996, r = Math.sqrt(i + 0.5); n.x = Math.cos(a) * r; n.y = Math.sin(a) * r; });
    for (let step = 0; step < 320; step++) {
      const heat = 0.9 * (1 - step / 320);
      for (const n of nodes) { n.dx = -n.x * 0.75; n.dy = -n.y * 0.75; }
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const a = nodes[i], b = nodes[j], x = a.x - b.x || random() - 0.5, y = a.y - b.y || random() - 0.5, push = 1.6 / (x * x + y * y);
        a.dx += x * push; a.dy += y * push; b.dx -= x * push; b.dy -= y * push;
      }
      for (const { a, b } of edges) {
        const x = b.x - a.x, y = b.y - a.y, pull = 0.55 / Math.sqrt(Math.min(a.edges.length, b.edges.length));
        a.dx += x * pull; a.dy += y * pull; b.dx -= x * pull; b.dy -= y * pull;
      }
      for (const n of nodes) { const d = Math.hypot(n.dx, n.dy) || 1, move = Math.min(d * 0.12, heat); n.x += n.dx / d * move; n.y += n.dy / d * move; }
    }
    const reach = (key) => { const all = nodes.map((n) => n[key]), low = Math.min(...all); return [low, Math.max(...all) - low || 1]; };
    const [left, across] = reach('x'), [top, down] = reach('y');
    for (const n of nodes) { n.x = box.x + (n.x - left) / across * box.w; n.y = box.y + (n.y - top) / down * box.h; }
    dust = Array.from({ length: Math.round(Math.min(170, width * height / 4200)) }, () => ({ x: random() * width, y: random() * height, phase: random() * 6.28, speed: 0.5 + random(), r: 0.6 + random() * 0.9 }));
  }

  function setNotes(notes, waiting) {
    const same = nodes.length === notes.length && notes.every((note, i) => nodes[i].name === note.name && nodes[i].links === note.links.join('\n'));
    if (!same) {
      const random = randomFrom(31);
      nodes = notes.map((note) => ({ name: note.name, links: note.links.join('\n'), edges: [], energy: 0, phase: random() * 6.28, drift: 0.7 + random() * 0.6 }));
      const byName = new Map(nodes.map((n) => [n.name, n]));
      const seen = new Set();
      edges = [];
      notes.forEach((note, i) => note.links.forEach((to) => {
        const a = nodes[i], b = byName.get(to), key = [note.name, to].sort().join('\n');
        if (!b || a === b || seen.has(key)) return;
        seen.add(key);
        const edge = { a, b, energy: 0, bend: (random() - 0.5) * 0.22 };
        edges.push(edge); a.edges.push(edge); b.edges.push(edge);
      }));
      for (const n of nodes) n.r = 2.4 + Math.min(5, Math.sqrt(n.edges.length) * 1.1);
      pulses = [];
      if (width) arrange();
    }
    for (const n of nodes) n.waiting = waiting.has(n.name);
    if (still) draw(0);
  }

  function fire(node, life) {
    node.energy = 1;
    const ways = [...node.edges].sort(() => Math.random() - 0.5).slice(0, life > 2 ? 4 : 2);
    for (const edge of ways) if (pulses.length < 60) pulses.push({ edge, from: node, t: 0, life, speed: (150 + Math.random() * 90) / Math.max(40, Math.hypot(edge.a.x - edge.b.x, edge.a.y - edge.b.y)) });
  }

  const middle = ({ a, b, bend }) => [(a.px + b.px) / 2 + (b.py - a.py) * bend, (a.py + b.py) / 2 - (b.px - a.px) * bend];
  const along = (from, to, [mx, my], t) => { const u = 1 - t; return [u * u * from.px + 2 * u * t * mx + t * t * to.px, u * u * from.py + 2 * u * t * my + t * t * to.py]; };

  function draw(now) {
    if (!width) return; // not on the page yet
    const time = now / 1000, step = Math.min(0.05, Math.max(0, time - last)); last = time;
    if (!still && time > next && nodes.length) { fire(nodes[Math.floor(Math.random() * nodes.length)], 3); next = time + 0.25 + Math.random() * 0.55; }
    g.clearRect(0, 0, width, height);
    g.globalCompositeOperation = 'lighter';

    for (const d of dust) { d.px = d.x + Math.sin(time * 0.13 * d.speed + d.phase) * 16; d.py = d.y + Math.cos(time * 0.11 * d.speed + d.phase * 2) * 14; }
    g.lineWidth = 0.6;
    for (let i = 0; i < dust.length; i++) for (let j = i + 1; j < dust.length; j++) {
      const d = Math.hypot(dust[i].px - dust[j].px, dust[i].py - dust[j].py);
      if (d < 105) { g.strokeStyle = `rgb(${MINT} / ${(1 - d / 105) * 0.13})`; g.beginPath(); g.moveTo(dust[i].px, dust[i].py); g.lineTo(dust[j].px, dust[j].py); g.stroke(); }
    }
    for (const d of dust) { g.fillStyle = `rgb(${MINT} / ${0.26 + 0.18 * Math.sin(time * 0.9 * d.speed + d.phase)})`; g.beginPath(); g.arc(d.px, d.py, d.r, 0, 7); g.fill(); }

    for (const n of nodes) {
      n.px = n.x + Math.sin(time * 0.34 * n.drift + n.phase) * 7; n.py = n.y + Math.cos(time * 0.29 * n.drift + n.phase * 1.7) * 6;
      n.energy *= Math.exp(-step * 1.9);
    }
    hover = pointer && nodes.reduce((best, n) => { const d = Math.hypot(n.px - pointer[0], n.py - pointer[1]); return d < (best?.d ?? 24) ? { n, d } : best; }, undefined)?.n;
    canvas.style.cursor = hover ? 'pointer' : '';

    for (const e of edges) {
      e.energy *= Math.exp(-step * 2.2);
      const chosen = hover && (e.a === hover || e.b === hover), light = chosen ? 0.75 : (0.17 + 0.55 * e.energy) * (hover ? 0.4 : 1), [mx, my] = middle(e);
      const fade = g.createLinearGradient(e.a.px, e.a.py, e.b.px, e.b.py + 0.01);
      // Brighter near the notes than in the middle, so many lines stay calm.
      fade.addColorStop(0, `rgb(${MINT} / ${Math.min(1, light * 1.7)})`); fade.addColorStop(0.5, `rgb(${MINT} / ${light * 0.75})`); fade.addColorStop(1, `rgb(${MINT} / ${Math.min(1, light * 1.7)})`);
      g.strokeStyle = fade; g.lineWidth = chosen ? 1.5 : 0.9 + e.energy * 0.9;
      g.beginPath(); g.moveTo(e.a.px, e.a.py); g.quadraticCurveTo(mx, my, e.b.px, e.b.py); g.stroke();
    }

    pulses = pulses.filter((p) => {
      p.t += step * p.speed; p.edge.energy = Math.max(p.edge.energy, 0.6);
      const to = p.edge.a === p.from ? p.edge.b : p.edge.a;
      if (p.t >= 1) { if (p.life > 1 && Math.random() < 0.6) fire(to, p.life - 1); else to.energy = Math.max(to.energy, 0.7); return false; }
      const m = middle(p.edge);
      for (let i = 0; i < 9; i++) { const t = p.t - i * 0.022; if (t < 0) break; const [x, y] = along(p.from, to, m, t), r = 7 - i * 0.6; g.globalAlpha = (1 - i / 9) * 0.55; g.drawImage(glow, x - r, y - r, r * 2, r * 2); }
      const [x, y] = along(p.from, to, m, p.t); g.globalAlpha = 1; g.drawImage(core, x - 1.8, y - 1.8, 3.6, 3.6);
      return true;
    });

    for (const n of nodes) {
      const near = hover && n.edges.some((e) => e.a === hover || e.b === hover), strong = n === hover || n.waiting, dim = hover && !near && n !== hover ? 0.35 : 1;
      const blink = still ? 0.6 : 0.5 + 0.5 * Math.sin(time * (0.7 + n.drift * 0.5) + n.phase), power = Math.max(n.energy, strong ? 0.9 : near ? 0.5 : 0);
      const halo = n.r * (4.5 + power * 5.5); g.globalAlpha = (0.28 + 0.22 * blink + 0.5 * power) * dim; g.drawImage(glow, n.px - halo, n.py - halo, halo * 2, halo * 2);
      const r = n.r * (1 + power * 0.35); g.globalAlpha = (0.5 + 0.25 * blink + 0.4 * power) * dim; g.drawImage(core, n.px - r, n.py - r, r * 2, r * 2);
      if (n.waiting && !still) { const beat = (time * 0.45) % 1; g.globalAlpha = (1 - beat) * 0.7; g.strokeStyle = `rgb(${MINT})`; g.lineWidth = 1.2; g.beginPath(); g.arc(n.px, n.py, n.r + 3 + beat * 20, 0, 7); g.stroke(); }
    }
    g.globalAlpha = 1; g.globalCompositeOperation = 'destination-out';
    // Fades out behind the words and towards the edges, so the page has no visible frame.
    const veil = (x0, y0, x1, y1, stops) => { const f = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([at, a]) => f.addColorStop(at, `rgb(0 0 0 / ${a})`)); g.fillStyle = f; g.fillRect(0, 0, width, height); };
    if (wide) veil(0, 0, width * 0.5, 0, [[0, 1], [0.55, 0.85], [1, 0]]);
    veil(0, height * (wide ? 0.72 : 0.56), 0, height, [[0, 0], [wide ? 1 : 0.55, 1]]);
    g.globalCompositeOperation = 'source-over';

    label.hidden = !hover;
    if (hover) {
      label.textContent = hover.name;
      label.style.transform = `translate(${Math.max(8, Math.min(width - label.offsetWidth - 8, hover.px - label.offsetWidth / 2))}px, ${Math.max(8, hover.py - label.offsetHeight - 14)}px)`;
    }
  }

  function resize() {
    const box = canvas.getBoundingClientRect();
    if (!box.width || (box.width === width && box.height === height)) return;
    width = box.width; height = box.height; wide = matchMedia('(min-width: 64.01rem)').matches; // same limit as in the stylesheet
    const scale = Math.min(2, devicePixelRatio || 1);
    canvas.width = width * scale; canvas.height = height * scale;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    arrange();
    if (still) draw(0);
  }
  const place = (event) => { const box = canvas.getBoundingClientRect(); return [event.clientX - box.left, event.clientY - box.top]; };
  canvas.onpointermove = (event) => { if (event.pointerType === 'mouse') { pointer = place(event); if (still) draw(0); } };
  canvas.onpointerleave = () => { pointer = undefined; if (still) draw(0); };
  canvas.onclick = (event) => { pointer = place(event); draw(performance.now()); const found = hover; pointer = undefined; if (found) onopen(found.name); };
  new ResizeObserver(resize).observe(canvas);

  let shown = 0; // 60 frames a second is enough, also on faster screens
  const loop = (now) => { if (now - shown > 14) { shown = now; draw(now); } running = requestAnimationFrame(loop); };
  return {
    setNotes,
    /** Only runs while Home is on screen. */
    run(on) { cancelAnimationFrame(running); running = undefined; if (on && !still) running = requestAnimationFrame(loop); },
  };
}
