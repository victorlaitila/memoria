// The page background: an even mesh that moves slowly like fabric, while light drifts over it and signals
// travel from point to point. It is only decoration, so it stays quiet and knows nothing about the notes.

const MINT = '143 229 180';
const SPACING = 118; // between points, in CSS pixels
const TRAIL = 110; // length of a signal's tail

const randomFrom = (seed) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

/** A soft light, drawn once and reused, because blurring every frame would be slow. */
function light() {
  const image = document.createElement('canvas');
  image.width = image.height = 128;
  const g = image.getContext('2d');
  const fade = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [at, alpha] of [
    [0, 1],
    [0.12, 0.62],
    [0.3, 0.22],
    [0.6, 0.05],
    [1, 0],
  ])
    fade.addColorStop(at, `rgb(${MINT} / ${alpha})`);
  g.fillStyle = fade;
  g.fillRect(0, 0, 128, 128);
  return image;
}

export function createNetwork(canvas) {
  const g = canvas.getContext('2d');
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const glow = light();
  let points = [];
  let edges = [];
  let signals = [];
  let width = 0;
  let height = 0;
  let last = 0;
  let next = 1;

  /** A loose honeycomb that continues past the edges of the page, so it has no visible frame. */
  function build() {
    const random = randomFrom(29);
    const around = () => (random() - 0.5) * SPACING * 0.62;
    points = [];
    edges = [];
    signals = [];
    for (let row = -1; row * SPACING * 0.87 < height + SPACING; row++)
      for (let column = -1; column * SPACING < width + SPACING; column++)
        points.push({
          x: (column + (row % 2 ? 0.5 : 0)) * SPACING + around(),
          y: row * SPACING * 0.87 + around(),
          depth: random() ** 1.6,
          energy: 0,
          near: [],
        });
    points.forEach((a, i) =>
      points.slice(i + 1).forEach((b) => {
        if (Math.hypot(a.x - b.x, a.y - b.y) > SPACING * 1.4 || random() < 0.24) return;
        const edge = { a, b, energy: 0 };
        edges.push(edge);
        a.near.push({ edge, to: b });
        b.near.push({ edge, to: a });
      }),
    );
  }

  function send() {
    const inside = points.filter((p) => p.near.length > 1 && p.x > 0 && p.x < width && p.y > 0 && p.y < height);
    let at = inside[Math.floor(Math.random() * inside.length)];
    if (!at) return;
    const path = [at];
    while (path.length < 7) {
      const ways = at.near.filter(({ to }) => !path.includes(to));
      if (!ways.length) break;
      const way = ways[Math.floor(Math.random() * ways.length)];
      path.push((at = way.to));
    }
    signals.push({ path, travelled: 0, reached: 0 });
  }

  /** The place a given distance along a path, following the moving points. */
  function along(path, distance) {
    for (let i = 1; i < path.length; i++) {
      const [a, b] = [path[i - 1], path[i]];
      const length = Math.hypot(b.px - a.px, b.py - a.py);
      if (distance <= length)
        return [a.px + ((b.px - a.px) * distance) / length, a.py + ((b.py - a.py) * distance) / length, i - 1];
      distance -= length;
    }
    return [path.at(-1).px, path.at(-1).py, path.length - 1];
  }

  function draw(now) {
    if (!width) return; // not on the page yet
    const time = now / 1000;
    const step = Math.min(0.05, Math.max(0, time - last));
    last = time;
    g.clearRect(0, 0, width, height);
    g.globalCompositeOperation = 'lighter';
    g.lineCap = 'round';
    g.strokeStyle = `rgb(${MINT})`;

    for (const p of points) {
      // Neighbours move almost together, which makes it one surface and not separate dots.
      const sway = 13 + 15 * p.depth;
      p.px = p.x + sway * (Math.sin(p.y * 0.0042 + time * 0.31) + 0.6 * Math.sin(p.x * 0.0061 - time * 0.23 + 1.7));
      p.py = p.y + sway * (Math.cos(p.x * 0.0038 - time * 0.27) + 0.6 * Math.sin(p.y * 0.0057 + time * 0.19 + 4.1));
      const wave =
        Math.sin(p.x * 0.0034 + p.y * 0.0021 - time * 0.33) + Math.sin(p.y * 0.0046 - p.x * 0.0017 + time * 0.24 + 2);
      p.lit = 0.16 + 0.84 * ((wave + 2) / 4) ** 2;
      p.energy *= Math.exp(-step * 1.3);
    }
    for (const { a, b } of edges) {
      const stretch = Math.max(0, 1 - Math.hypot(a.px - b.px, a.py - b.py) / (SPACING * 1.75));
      g.globalAlpha = Math.min(1, (a.lit + b.lit) * (0.12 + 0.5 * stretch) + (a.energy + b.energy) * 0.12);
      g.lineWidth = 0.7 + 0.25 * (a.depth + b.depth);
      g.beginPath();
      g.moveTo(a.px, a.py);
      g.lineTo(b.px, b.py);
      g.stroke();
    }

    if (!still && time > next) {
      if (signals.length < 5) send();
      next = time + 1.1 + Math.random() * 1.3;
    }
    signals = signals.filter((s) => {
      s.travelled += step * 95;
      const [x, y, passed] = along(s.path, s.travelled);
      for (; s.reached <= passed; s.reached++) s.path[s.reached].energy = 1;
      const over = passed === s.path.length - 1;
      s.fade = over ? (s.fade ?? 1) - step * 1.6 : 1;
      if (s.fade <= 0) return false;
      const appear = Math.min(1, s.travelled / 60) * s.fade;
      const pieces = 16;
      let from = [x, y];
      for (let i = 1; i <= pieces; i++) {
        const back = s.travelled - (TRAIL * i) / pieces;
        if (back < 0) break;
        const to = along(s.path, back);
        g.globalAlpha = appear * (1 - i / pieces) ** 1.6;
        g.lineWidth = 0.8 + 1.3 * (1 - i / pieces);
        g.beginPath();
        g.moveTo(from[0], from[1]);
        g.lineTo(to[0], to[1]);
        g.stroke();
        from = to;
      }
      g.globalAlpha = appear;
      g.drawImage(glow, x - 13, y - 13, 26, 26);
      return true;
    });

    g.fillStyle = `rgb(${MINT})`;
    for (const p of points) {
      const halo = (7 + 34 * p.depth ** 1.5) * (1 + 0.4 * p.energy); // the closest ones are larger and softer, for depth
      g.globalAlpha = Math.min(1, p.lit * (0.35 + 0.6 * p.depth) + p.energy * 0.4);
      g.drawImage(glow, p.px - halo, p.py - halo, halo * 2, halo * 2);
      g.globalAlpha = Math.min(1, 0.25 + p.lit * 0.6 + p.energy * 0.4);
      g.beginPath();
      g.arc(p.px, p.py, 0.9 + 1.5 * p.depth, 0, 7);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  new ResizeObserver(() => {
    const box = canvas.getBoundingClientRect();
    if (!box.width || (box.width === width && box.height === height)) return;
    width = box.width;
    height = box.height;
    const scale = Math.min(2, devicePixelRatio || 1);
    canvas.width = width * scale;
    canvas.height = height * scale;
    g.setTransform(scale, 0, 0, scale, 0, 0);
    build();
    draw(last * 1000);
  }).observe(canvas);

  let shown = 0; // at most 60 frames a second, also on faster screens
  if (!still)
    requestAnimationFrame(function loop(now) {
      if (now - shown > 14) {
        shown = now;
        draw(now);
      }
      requestAnimationFrame(loop);
    });
}
