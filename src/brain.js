// Draws the notes as a glass brain with WebGL. The folds are made up, the lights and fibres are the real notes and links.

const HEAD = `#version 300 es
precision highp float;
uniform vec2 uScale; uniform vec4 uTurn; uniform float uTime;
const vec3 MINT = vec3(.40, .92, .64);`;
const PROJECT = `
vec3 turn(vec3 p) { p = vec3(p.x * uTurn.y + p.z * uTurn.x, p.y, p.z * uTurn.y - p.x * uTurn.x); return vec3(p.x, p.y * uTurn.w - p.z * uTurn.z, p.y * uTurn.z + p.z * uTurn.w); }
vec4 project(vec3 p) { return vec4(p.xy * 4.2 / (4.2 - p.z) * uScale, -p.z * .4, 1.); }`;

function randomFrom(seed) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

// Equal waves in random directions cross zero along winding lines. Those become the grooves between the folds.
const WAVES = (() => {
  const random = randomFrom(41);
  return Array.from({ length: 20 }, () => {
    const u = random() * 2 - 1, a = random() * 6.2832, r = Math.sqrt(1 - u * u), k = 29 + random() * 2;
    return [r * Math.cos(a) * k, r * Math.sin(a) * k, u * k, random() * 6.2832];
  });
})();
const foldHeight = (x, y, z) => {
  let n = 0;
  for (const [a, b, c, phase] of WAVES) n += Math.cos(a * x + b * y + c * z + phase);
  const m = Math.sqrt((n / 3.2) ** 2 + 0.09) - 0.3; // softer than in the shader, or the grid shows along the grooves
  return m / (m + 0.3);
};

const SURFACE = [`${HEAD}${PROJECT}
in vec3 aPosition, aNormal, aRest; uniform float uSide;
out vec3 vNormal, vPosition, vRest, vView;
void main() { vPosition = aPosition * vec3(uSide, 1., 1.); vNormal = aNormal; vRest = aRest; vView = turn(vPosition); gl_Position = project(vView); }`,
`${HEAD}${PROJECT}
in vec3 vNormal, vPosition, vRest, vView; out vec4 color;
uniform vec4 uTarget, uWave; uniform float uSide;
const vec4 WAVES[${WAVES.length}] = vec4[](${WAVES.map((w) => `vec4(${w.map((v) => v.toFixed(5)).join(', ')})`).join(', ')});
void main() {
  // The folds are worked out for every pixel, so they stay sharp at any size.
  float n0 = 0.; vec3 slope = vec3(0.);
  for (int i = 0; i < ${WAVES.length}; i++) { float a = dot(WAVES[i].xyz, vRest) + WAVES[i].w; n0 += cos(a); slope -= sin(a) * WAVES[i].xyz; }
  n0 /= 3.2; slope /= 3.2;
  float root = sqrt(n0 * n0 + .012), m = root - .11, height = m / (m + .3);
  slope *= n0 / root * .3 / ((m + .3) * (m + .3));
  vec3 base = normalize(vNormal);
  vec3 bent = normalize(base - .040 * (slope - base * dot(slope, base)));
  vec3 n = turn(bent * vec3(uSide, 1., 1.)), smoothed = turn(base * vec3(uSide, 1., 1.));
  vec3 view = normalize(vec3(0., 0., 4.2) - vView), r = reflect(-view, n);
  float facing = max(dot(n, view), 0.), edge = pow(1. - max(dot(smoothed, view), 0.), 3.), rim = pow(1. - facing, 3.);
  vec3 key = normalize(vec3(-.5, .72, .6));
  float light = pow(max(dot(n, key) * .6 + .4, 0.), 2.4), shape = mix(.35, 1., max(dot(smoothed, key) * .5 + .5, 0.));
  float groove = 1. - smoothstep(0., .5, height), open = mix(.05, 1., smoothstep(.0, .52, height));
  // Soft studio lights reflected in the surface make it read as glass.
  float window = smoothstep(.70, .96, dot(r, normalize(vec3(-.45, .66, .6)))), strip = smoothstep(.84, .98, dot(r, normalize(vec3(.78, -.05, .62))));
  vec3 c = mix(vec3(.004, .017, .013), vec3(.070, .220, .152), light) * open * shape;
  c += vec3(.50, .86, .70) * (window * .17 + strip * .09) * open;
  c += vec3(.88, 1., .94) * pow(max(dot(r, key), 0.), 90.) * .42 * open;
  c += MINT * (rim * .20 * open + edge * .42 * mix(.35, 1., open));
  // Signals running along the grooves
  float flow = sin(dot(vPosition, vec3(3.4, 4.6, 2.1)) + 1.7 * sin(vPosition.y * 3.1 + uTime * .23) - uTime * 1.05);
  c += MINT * pow(groove, 2.2) * (.045 + .80 * pow(.5 + .5 * flow, 10.));
  float d = distance(vPosition, uTarget.xyz);
  c += MINT * uTarget.w * exp(-d * d * 22.) * (.09 + .62 * groove);
  float w = distance(vPosition, uWave.xyz) - uWave.w * 1.5;
  c += MINT * exp(-w * w * 55.) * smoothstep(1.7, .1, uWave.w) * (.25 + 1.7 * groove);
  color = vec4(c, 1.);
}`];

const FIBRE = [`${HEAD}${PROJECT}
in vec3 aPosition, aAhead; in vec3 aData; uniform vec2 uPixel; uniform float uWidth;
out float vSide, vAlong, vSeed;
void main() {
  vec4 a = project(turn(aPosition)), b = project(turn(aAhead));
  vec2 along = normalize((b.xy - a.xy) / uPixel + 1e-6);
  a.xy += vec2(-along.y, along.x) * aData.x * uWidth * uPixel; a.z -= .012;
  vSide = aData.x; vAlong = aData.y; vSeed = aData.z; gl_Position = a;
}`,
`${HEAD}
in float vSide, vAlong, vSeed; uniform float uLit; out vec4 color;
void main() {
  float across = 1. - abs(vSide), core = smoothstep(.62, .95, across), glow = across * across * .28;
  float ends = smoothstep(0., .06, vAlong) * smoothstep(1., .94, vAlong);
  float t = fract(uTime * mix(.11, .24, uLit) + vSeed), back = fract(t - vAlong + 1.);
  float pulse = smoothstep(0., .035, back) * exp(-back * 9.) * ends;
  color = vec4((MINT * mix(.07, .50, uLit) * ends + vec3(.75, 1., .87) * pulse * mix(.40, 1.9, uLit)) * (core + glow), 0.);
}`];

const LIGHT = [`${HEAD}${PROJECT}
in vec3 aPosition; in vec3 aData; uniform float uUnit; out float vState, vPhase;
void main() { vState = aData.y; vPhase = aData.z; gl_Position = project(turn(aPosition)); gl_Position.z -= .03; gl_PointSize = aData.x * uUnit; }`,
`${HEAD}
in float vState, vPhase; out vec4 color;
void main() {
  float d = length(gl_PointCoord - .5) * 2.; if (d > 1.) discard;
  float chosen = step(1.5, vState), twinkle = .86 + .14 * sin(uTime * 1.3 + vPhase), size = mix(.30, .15, chosen);
  float core = 1. - smoothstep(size - .07, size, d), glow = pow(1. - d, 3.);
  float beat = fract(uTime * .45), ring = chosen * (1. - beat) * exp(-pow((d - .15 - beat * .72) * 22., 2.));
  color = vec4((vec3(.86, 1., .93) * core * 1.25 + MINT * (glow * mix(.45, .95, min(vState, 1.)) + ring * .8)) * twinkle, 0.);
}`];

const SCREEN = `#version 300 es
out vec2 vUv; void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); vUv = p; gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
const BLUR = [SCREEN, `#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uImage; uniform vec2 uStep; uniform float uCut; out vec4 color;
void main() {
  vec3 sum = vec3(0.); float total = 0.;
  for (int i = -7; i <= 7; i++) { float w = exp(-float(i * i) / 22.); sum += max(texture(uImage, vUv + uStep * float(i)).rgb - uCut, 0.) * w; total += w; }
  color = vec4(sum / total, 1.);
}`];
const FINISH = [SCREEN, `#version 300 es
precision highp float; in vec2 vUv; uniform sampler2D uImage, uNear, uFar; out vec4 color;
void main() {
  vec4 image = texture(uImage, vUv);
  vec3 c = image.rgb + texture(uNear, vUv).rgb * .75 + texture(uFar, vUv).rgb * .85;
  c = 1. - exp(-c * 1.35);
  c += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - .5) / 255.; // hides banding in dark areas
  color = vec4(c, max(image.a, max(c.r, max(c.g, c.b))));
}`];

/** One half of the brain. The other half is the same shape, mirrored. */
function buildHalf() {
  const COLUMNS = 480, ROWS = 320, count = (COLUMNS + 1) * (ROWS + 1);
  const positions = new Float32Array(count * 3), rest = new Float32Array(count * 3), normals = new Float32Array(count * 3), heights = new Float32Array(count);
  for (let row = 0, i = 0; row <= ROWS; row++) {
    const down = Math.PI * row / ROWS, dy = Math.cos(down), ring = Math.sin(down);
    for (let column = 0; column <= COLUMNS; column++, i++) {
      const around = 2 * Math.PI * column / COLUMNS, dx = ring * Math.cos(around), dz = ring * Math.sin(around);
      const outward = dx > 0 ? dx * 0.47 : -0.335 * Math.sin(Math.min(1, -dx * 1.5) * Math.PI / 2); // flat towards the other half
      let x = 0.36 + outward, y = dy * 1.04, z = dz * (dz > 0 ? 0.66 : 0.5);
      x *= 1 - 0.1 * y - 0.05 * y * y;
      z -= 0.1 * y * y;
      rest.set([x, y, z], i * 3);
      heights[i] = foldHeight(x, y, z);
    }
  }
  const index = new Uint32Array(COLUMNS * ROWS * 6);
  for (let row = 0, o = 0; row < ROWS; row++) for (let column = 0; column < COLUMNS; column++) {
    const a = row * (COLUMNS + 1) + column, b = a + COLUMNS + 1;
    for (const v of [a, a + 1, b, b, a + 1, b + 1]) index[o++] = v;
  }
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [index[i] * 3, index[i + 1] * 3, index[i + 2] * 3], p = rest;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2], vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) { normals[v] += nx; normals[v + 1] += ny; normals[v + 2] += nz; }
  }
  for (let row = 0; row <= ROWS; row++) { // the first and last column are the same place
    const a = row * (COLUMNS + 1) * 3, b = a + COLUMNS * 3;
    for (let k = 0; k < 3; k++) normals[a + k] = normals[b + k] = normals[a + k] + normals[b + k];
  }
  for (let i = 0; i < count * 3; i += 3) {
    const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]) || 1;
    // Points away from the middle of this half, whichever way the triangles wind.
    const sign = normals[i] * (rest[i] - 0.36) + normals[i + 1] * rest[i + 1] + normals[i + 2] * rest[i + 2] < 0 ? -1 : 1;
    for (let k = 0; k < 3; k++) {
      normals[i + k] *= sign / length;
      positions[i + k] = rest[i + k] + normals[i + k] * 0.024 * (heights[i / 3] - 0.5);
    }
  }
  return { positions, rest, normals, heights, index };
}

/** Returns undefined where WebGL 2 isn't available. The dashboard works without the picture. */
export function createBrain(canvas, { still = false, onframe = () => {} } = {}) {
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true, alpha: true });
  if (!gl) return undefined;
  const wide = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
  gl.getExtension('OES_texture_float_linear');
  const FORMAT = wide ? gl.RGBA16F : gl.RGBA8, KIND = wide ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

  const program = ([vertex, fragment]) => {
    const p = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
      gl.attachShader(p, shader);
    }
    gl.linkProgram(p);
    const uniforms = {};
    for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) { const { name } = gl.getActiveUniform(p, i); uniforms[name] = gl.getUniformLocation(p, name); }
    return { p, uniforms };
  };
  const surface = program(SURFACE), fibre = program(FIBRE), light = program(LIGHT), blur = program(BLUR), finish = program(FINISH);
  const fill = (target, data) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b; };
  const free = (old) => { if (old) { gl.deleteVertexArray(old.array); old.buffers.forEach((b) => gl.deleteBuffer(b)); } };
  const attribute = (shader, name, size, stride = 0, offset = 0) => { const at = gl.getAttribLocation(shader.p, name); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, size, gl.FLOAT, false, stride * 4, offset * 4); };

  const half = buildHalf(), body = gl.createVertexArray();
  gl.bindVertexArray(body);
  fill(gl.ARRAY_BUFFER, half.positions); attribute(surface, 'aPosition', 3);
  fill(gl.ARRAY_BUFFER, half.normals); attribute(surface, 'aNormal', 3);
  fill(gl.ARRAY_BUFFER, half.rest); attribute(surface, 'aRest', 3);
  fill(gl.ELEMENT_ARRAY_BUFFER, half.index);
  const empty = gl.createVertexArray();

  // ---- Notes and links
  let notes = [], where = new Map(), links = [], target, wave, fibres, lights;
  const SEGMENTS = 36;

  /** Even places on top of the folds, so the notes fill the brain whatever their number. */
  function places(count) {
    const random = randomFrom(9), { positions: p, normals: n, heights } = half, options = [];
    for (let tries = 0; options.length < 1600 && tries < 200000; tries++) {
      const v = Math.floor(random() * heights.length), i = v * 3;
      if (heights[v] < 0.45 || n[i + 1] * 0.3 + n[i + 2] * 0.95 < 0.62 || p[i] < 0.12) continue;
      const side = random() < 0.5 ? -1 : 1;
      options.push([side * (p[i] + n[i] * 0.015), p[i + 1] + n[i + 1] * 0.015, p[i + 2] + n[i + 2] * 0.015]);
    }
    const chosen = [[-0.4, 0.5, 0.5]].map((goal) => options.reduce((a, b) => (Math.hypot(b[0] - goal[0], b[1] - goal[1]) < Math.hypot(a[0] - goal[0], a[1] - goal[1]) ? b : a)));
    const gap = options.map((o) => Math.hypot(...o.map((v, k) => v - chosen[0][k])));
    while (chosen.length < count) {
      const best = gap.indexOf(Math.max(...gap)), spot = options[best];
      chosen.push(spot);
      options.forEach((o, i) => (gap[i] = Math.min(gap[i], Math.hypot(o[0] - spot[0], o[1] - spot[1], o[2] - spot[2]))));
    }
    return chosen.slice(0, count);
  }

  function setNotes(list) {
    notes = [...list].sort((a, b) => a.folder.localeCompare(b.folder) || a.name.localeCompare(b.name));
    // Going around the brain in order keeps the notes of one folder together.
    const spots = notes.length ? places(notes.length).sort((a, b) => Math.atan2(a[0], a[1]) - Math.atan2(b[0], b[1])) : [];
    where = new Map(notes.map((note, i) => [note.name, spots[i]]));
    const seen = new Set();
    links = notes.flatMap((note) => note.links.filter((to) => where.has(to) && to !== note.name).map((to) => [note.name, to]))
      .filter((pair) => { const key = [...pair].sort().join('\n'); return !seen.has(key) && seen.add(key); });

    const vertices = [], index = [];
    links.forEach(([from, to], l) => {
      const a = where.get(from), b = where.get(to), far = Math.hypot(...a.map((v, k) => v - b[k])), lift = 0.08 + far * far * 0.22;
      const middle = a.map((v, k) => (v + b[k]) / 2), out = Math.hypot(...middle) || 1, bend = (l % 2 ? 0.24 : -0.24), sideways = [a[1] - b[1], b[0] - a[0], 0];
      const top = middle.map((v, k) => v + (v / out) * lift * (k === 2 ? 1.5 : 0.5) + sideways[k] * bend);
      const curve = (t) => a.map((v, k) => v * (1 - t) ** 2 + 2 * top[k] * t * (1 - t) + b[k] * t * t);
      for (let s = 0; s <= SEGMENTS; s++) {
        const t = s / SEGMENTS, here = curve(t), ahead = curve(t + 0.01);
        for (const side of [-1, 1]) vertices.push(...here, ...ahead, side, t, (l * 0.618) % 1);
        if (s < SEGMENTS) { const v = (l * (SEGMENTS + 1) + s) * 2; index.push(v, v + 1, v + 2, v + 2, v + 1, v + 3); }
      }
    });
    free(fibres);
    fibres = { array: gl.createVertexArray(), buffers: [] }; gl.bindVertexArray(fibres.array);
    fibres.buffers.push(fill(gl.ARRAY_BUFFER, new Float32Array(vertices)));
    attribute(fibre, 'aPosition', 3, 9, 0); attribute(fibre, 'aAhead', 3, 9, 3); attribute(fibre, 'aData', 3, 9, 6);
    fibres.buffers.push(fill(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(index)));
    if (!where.has(target)) target = undefined;
    focus(target);
  }

  function focus(name) {
    target = where.has(name) ? name : undefined;
    const near = new Set(links.filter((l) => l.includes(target)).flat());
    const count = (n) => links.filter((l) => l.includes(n)).length;
    const data = notes.flatMap(({ name: n }, i) => [...where.get(n), n === target ? 74 : 21 + Math.min(12, count(n) * 1.1) + (near.has(n) ? 6 : 0), n === target ? 2 : near.has(n) ? 1 : 0, i * 2.4]);
    free(lights);
    lights = { array: gl.createVertexArray(), buffers: [] }; gl.bindVertexArray(lights.array);
    lights.buffers.push(fill(gl.ARRAY_BUFFER, new Float32Array(data)));
    attribute(light, 'aPosition', 3, 6, 0); attribute(light, 'aData', 3, 6, 3);
    if (still) requestAnimationFrame(draw);
  }

  // ---- Drawing
  let width = 0, height = 0, scale = 1, size = 1, sheets = [], angle = [0, 1, 0, 1];
  const sheet = (w, h, samples) => {
    const f = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    if (samples) {
      const color = gl.createRenderbuffer(), depth = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, color); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, FORMAT, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth); gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      return { f, w, h, free: () => { gl.deleteFramebuffer(f); gl.deleteRenderbuffer(color); gl.deleteRenderbuffer(depth); } };
    }
    const image = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, image);
    gl.texImage2D(gl.TEXTURE_2D, 0, FORMAT, w, h, 0, gl.RGBA, KIND, null);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
    return { f, w, h, image, free: () => { gl.deleteFramebuffer(f); gl.deleteTexture(image); } };
  };

  function resize() {
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height) return;
    width = box.width; height = box.height; scale = Math.min(2, devicePixelRatio || 1); size = Math.min(width / 1.95, height / 2.35);
    const w = (canvas.width = Math.round(width * scale)), h = (canvas.height = Math.round(height * scale)), part = (n) => [Math.max(1, Math.round(w / n)), Math.max(1, Math.round(h / n))];
    sheets.forEach((s) => s.free());
    sheets = [sheet(w, h, Math.min(4, gl.getParameter(gl.MAX_SAMPLES))), sheet(w, h), sheet(...part(4)), sheet(...part(4)), sheet(...part(12)), sheet(...part(12))];
    if (still) requestAnimationFrame(draw);
  }

  /** The same calculation as in the shaders, for labels and clicks. */
  function position(name) {
    const p = where.get(name);
    if (!p) return undefined;
    const [sy, cy, sx, cx] = angle, x = p[0] * cy + p[2] * sy, z = p[2] * cy - p[0] * sy, y = p[1] * cx - z * sx, k = 4.2 / (4.2 - (p[1] * sx + z * cx));
    return [width / 2 + x * k * size, height / 2 - y * k * size];
  }

  function draw(now) {
    if (!sheets.length || !lights) return;
    const time = still ? 4 : now / 1000, yaw = still ? 0 : Math.sin(time * 0.32) * 0.2, tilt = 0.3 + (still ? 0 : Math.sin(time * 0.21) * 0.05);
    angle = [Math.sin(yaw), Math.cos(yaw), Math.sin(tilt), Math.cos(tilt)];
    const [scene, flat, nearA, nearB, farA, farB] = sheets, zoom = [2 * size / width, 2 * size / height];
    const use = ({ p, uniforms }, vao) => { gl.useProgram(p); gl.bindVertexArray(vao); if (uniforms.uScale) gl.uniform2f(uniforms.uScale, ...zoom); if (uniforms.uTurn) gl.uniform4f(uniforms.uTurn, ...angle); if (uniforms.uTime) gl.uniform1f(uniforms.uTime, time); return uniforms; };

    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.f); gl.viewport(0, 0, scene.w, scene.h);
    gl.clearColor(0, 0, 0, 0); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND);
    let u = use(surface, body);
    const age = wave ? (now - wave.start) / 1000 : 9;
    if (age > 1.8) wave = undefined;
    gl.uniform4f(u.uTarget, ...(where.get(target) ?? [0, 0, 0]), target ? 1 : 0); gl.uniform4f(u.uWave, ...(wave?.from ?? [0, 0, 0]), age);
    for (const side of [1, -1]) { gl.uniform1f(u.uSide, side); gl.drawElements(gl.TRIANGLES, half.index.length, gl.UNSIGNED_INT, 0); }

    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ZERO, gl.ONE); gl.depthMask(false);
    const unit = size / 330 * scale;
    u = use(fibre, fibres.array); gl.uniform2f(u.uPixel, 2 / scene.w, 2 / scene.h);
    const each = SEGMENTS * 6;
    gl.uniform1f(u.uLit, 0); gl.uniform1f(u.uWidth, 3.6 * unit); if (links.length) gl.drawElements(gl.TRIANGLES, links.length * each, gl.UNSIGNED_INT, 0);
    gl.uniform1f(u.uLit, 1); gl.uniform1f(u.uWidth, 9. * unit);
    links.forEach((l, i) => { if (l.includes(target)) gl.drawElements(gl.TRIANGLES, each, gl.UNSIGNED_INT, i * each * 4); });
    u = use(light, lights.array); gl.uniform1f(u.uUnit, unit * 1.15); gl.drawArrays(gl.POINTS, 0, notes.length);

    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.f); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, flat.f); gl.blitFramebuffer(0, 0, scene.w, scene.h, 0, 0, scene.w, scene.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    const pass = (from, to, x, y, cut) => { gl.bindFramebuffer(gl.FRAMEBUFFER, to.f); gl.viewport(0, 0, to.w, to.h); u = use(blur, empty); gl.bindTexture(gl.TEXTURE_2D, from.image); gl.uniform2f(u.uStep, x / to.w, y / to.h); gl.uniform1f(u.uCut, cut); gl.drawArrays(gl.TRIANGLES, 0, 3); };
    gl.activeTexture(gl.TEXTURE0);
    pass(flat, nearA, 1, 0, 0.32); pass(nearA, nearB, 0, 1, 0); pass(nearB, farA, 1, 0, 0); pass(farA, farB, 0, 1, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, scene.w, scene.h); u = use(finish, empty);
    [[u.uImage, flat], [u.uNear, nearB], [u.uFar, farB]].forEach(([at, s], i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, s.image); gl.uniform1i(at, i); });
    gl.drawArrays(gl.TRIANGLES, 0, 3); gl.activeTexture(gl.TEXTURE0);
    onframe();
  }

  new ResizeObserver(resize).observe(canvas);
  resize(); setNotes([]);
  let last = 0; // 60 frames a second is enough, also on faster screens
  if (!still) requestAnimationFrame(function loop(now) { if (now - last > 14) { last = now; draw(now); } requestAnimationFrame(loop); });
  return {
    setNotes, focus, position,
    /** Light spreading from a note, when a change to it is approved. */
    pulse(name) { if (!still && where.has(name)) wave = { from: where.get(name), start: performance.now() }; },
    noteAt(x, y) {
      let best, short = 20;
      for (const { name } of notes) { const [px, py] = position(name), d = Math.hypot(px - x, py - y); if (d < short) { short = d; best = name; } }
      return best;
    },
  };
}
