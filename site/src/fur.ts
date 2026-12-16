// The plush's renderer: the U and its dot as real geometry, drawn live by the GPU in WebGL2 with
// shell fur (face round, decisions FCM3 to FCM9). The fur is a look, not geometry: a smooth body
// with layered shells over it, each shell cut from one fixed strand pattern, so the coat is a short,
// dense plush pile and its outline a soft fuzz. It turns with the body, and its tips sway a little
// in the air (the founder, 2026-11-17: "lets have them sway a little and smaller way smaller so
// looks natural or something and still light for high speed page"); the sway is a few sines in the
// vertex shader, held still under reduced motion. The forms are built here from numbers, so they
// weigh nothing to download. The numbers, the colours and the four lights were first those of the
// offline Blender scene the early stills came from; that scene is retired (FCF9) and this file is
// now their only source, the stills included.

/** Linear colours and the lights: the orange pile, the white coat, four area lights and the cream
 * sky. */
const look = {
  coat: [1.0, 0.99, 0.96],
  // The roots are the same white and orange in shade, never grey or brown: with a short pile the
  // eye sees down to them everywhere.
  coatRoot: [0.76, 0.71, 0.63],
  pile: [1.0, 0.36, 0.03],
  pileRoot: [0.62, 0.15, 0.01],
  sheen: [1.0, 0.62, 0.12],
  sky: [0.93, 0.86, 0.74],
  // Each light's place and its strength at the U (its power over the square of its distance,
  // the key as one), warm white as the scene's.
  lights: [
    { at: [-3.2, -4.2, 4.0], power: 1.0, colour: [1.0, 0.95, 0.88] },
    { at: [4.0, -3.2, 0.6], power: 0.29, colour: [1.0, 0.93, 0.84] },
    { at: [1.6, 3.6, 3.4], power: 0.54, colour: [1.0, 0.9, 0.78] },
    { at: [0.0, -2.0, -3.4], power: 0.34, colour: [1.0, 0.86, 0.7] },
  ],
} as const;

/** The U's form: a stuffed tube of radius 0.27 along a spine
 * (a tall left stroke, a round bowl of radius 0.56, a shorter right stroke), flattened to 0.9 front
 * to back, its ends rounded over the last radius. `coat` is how much deeper the two broad faces
 * stand (the white coat's under-fur), and `square` how square the cross-section's shoulders are
 * (1 is an ellipse, smaller is squarer). */
const form = {
  bowl: 0.56,
  left: 0.98,
  right: 0.46,
  radius: 0.27,
  flat: 0.9,
  coat: 0.15,
  square: 0.8,
  /** Where the white coat starts and is whole, by how squarely a point faces front or back. */
  seam: { from: 0.25, to: 0.33 },
};

type Vec3 = [number, number, number];
type Mat4 = Float32Array;

// The sway (the founder, 2026-11-17: "lets have them sway a little"): air in a room, not wind.
// Only the tips move, a little, slowly, and each patch of the coat on its own phase, so the coat
// never moves as one sheet. It is a few sines in the vertex shader; nothing is rebuilt.
const swaySource = `
uniform float uTime;
uniform float uSway;
vec3 sway(vec3 at, vec3 n) {
  float phase = dot(at, vec3(7.3, 5.9, 8.7));
  float t = uTime;
  vec3 w = vec3(
    sin(t * 1.1 + phase) + 0.5 * sin(t * 1.9 + phase * 2.3),
    sin(t * 0.9 + phase * 1.4 + 1.7) + 0.5 * sin(t * 1.6 + phase * 0.7),
    0.6 * sin(t * 1.3 + phase * 0.8 + 3.1)
  );
  return (w - n * dot(w, n)) * uSway;
}`;

const vertexSource = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNor;
layout(location = 2) in vec2 aUv;
layout(location = 3) in float aCoat;
uniform mat4 uModel;
uniform mat4 uViewProj;
uniform float uShells;
uniform vec2 uLength;
uniform vec2 uComb;
${swaySource}
out vec2 vUv;
out vec3 vNor;
out vec3 vPos;
out vec3 vObj;
out float vH;
out float vCoat;
out vec3 vSeamN;
void main() {
  float h = uShells > 0.0 ? float(gl_InstanceID + 1) / uShells : 0.0;
  // The white coat on the two broad faces, the orange pile round the edge, with the soft seam
  // a stitched plush has (the scene's face weights, laid on when the body is built).
  float coat = aCoat;
  float len = mix(uLength.x, uLength.y, coat);
  float comb = mix(uComb.x, uComb.y, coat);
  // Brushed a little downward along the surface, more toward the tips.
  vec3 down = vec3(0.0, 0.0, -1.0);
  vec3 along = down - aNor * dot(down, aNor);
  vec3 p = aPos + len * h * (aNor + (along * comb + sway(aPos, aNor)) * h);
  vec4 world = uModel * vec4(p, 1.0);
  vPos = world.xyz;
  vNor = mat3(uModel) * aNor;
  vObj = aPos;
  vSeamN = aNor;
  vUv = aUv;
  vH = h;
  vCoat = coat;
  gl_Position = uViewProj * world;
}`;

// The light both passes share: the scene's four lights wrapped round the fur, the cream sky, a
// sheen on the orange pile and the rim where the coat turns away and catches the light.
const shadeSource = `
uniform vec3 uLightDir[4];
uniform vec3 uLightCol[4];
uniform vec3 uSky;
uniform vec3 uCoat;
uniform vec3 uCoatRoot;
uniform vec3 uPile;
uniform vec3 uPileRoot;
uniform vec3 uSheen;
uniform float uGain;
uniform vec2 uSeam;

// The seam between the white coat and the orange pile, found for each pixel from the body's own
// normal, so it runs as a clean curve over the rounded ends and never steps with the triangles.
// A body with no coat (the dot) passes a seam that never opens.
float seam(vec3 n, float laid) {
  return uSeam.y > uSeam.x ? smoothstep(uSeam.x, uSeam.y, abs(normalize(n).y)) : laid;
}

vec3 encode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

vec3 shade(vec3 n, vec3 v, float depth, float coat, float jitter) {
  vec3 tint = mix(mix(uPileRoot, uPile, depth), mix(uCoatRoot, uCoat, depth), coat);
  tint *= 0.9 + 0.2 * jitter;
  vec3 light = uSky * (0.24 + 0.12 * n.z);
  vec3 sheen = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 l = uLightDir[i];
    // Wrapped: fur scatters light a little round its own edge.
    float lit = max(0.0, (dot(n, l) + 0.3) / 1.3);
    light += uLightCol[i] * lit * lit;
    vec3 hv = normalize(l + v);
    sheen += uLightCol[i] * pow(max(dot(n, hv), 0.0), 10.0) * (0.35 + 0.65 * depth);
  }
  float edge = 1.0 - max(dot(n, v), 0.0);
  vec3 colour = tint * light * uGain;
  colour += (1.0 - coat) * uSheen * sheen * 0.45;
  colour += mix(uPile, uCoat, coat) * edge * edge * edge * 0.42 * depth;
  return colour;
}`;

const fragmentSource = `#version 300 es
precision highp float;
in vec2 vUv;
in vec3 vNor;
in vec3 vPos;
in vec3 vObj;
in float vH;
in float vCoat;
in vec3 vSeamN;
uniform sampler2D uFur;
uniform vec3 uEye;
uniform vec2 uScale;
uniform float uAround;
uniform float uTriplanar;
out vec4 outColour;
${shadeSource}

void main() {
  float coat = seam(vSeamN, vCoat);
  float scale = mix(uScale.x, uScale.y, coat);
  vec4 fur;
  if (uTriplanar > 0.5) {
    vec3 w = pow(abs(normalize(vObj)), vec3(4.0));
    w /= w.x + w.y + w.z;
    fur = texture(uFur, vObj.yz * scale, -0.4) * w.x + texture(uFur, vObj.xz * scale, -0.4) * w.y +
      texture(uFur, vObj.xy * scale, -0.4) * w.z;
  } else {
    // Along the spine in units of length; round it a whole number of tiles, so it never seams.
    fur = texture(uFur, vec2(vUv.x * scale, vUv.y * floor(uAround * scale + 0.5)), -0.4);
  }
  vec3 n = normalize(vNor);
  vec3 v = normalize(uEye - vPos);
  float alpha = 1.0;
  float facing = abs(dot(n, v));
  if (vH > 0.0) {
    // Each strand is a cone in the pattern: higher shells cut a smaller disc of it.
    alpha = smoothstep(vH - 0.035, vH + 0.015, fur.r);
    alpha *= 1.0 - vH * vH * 0.3;
    // Seen edge on, the pattern is minified into a haze and stacked shells smear into a soft band
    // past the outline (FCF2): the outer ones thin out there and the fins draw the hair instead.
    alpha *= mix(1.0, smoothstep(0.12, 0.62, facing), smoothstep(0.06, 0.4, vH));
    if (alpha < 0.003) discard;
  }
  // Deep in the coat is shaded, the tips catch the light. The pile is short, so between its
  // strands the eye sees the body: it is shaded as fur half way down, never as a grey or brown
  // root, and where the shells thin out it takes the coat's own colour.
  // Seen edge on, many low shells stack up along the outline: they take the lit colour there too,
  // or the outline would read as a dark ring.
  float graze = 1.0 - smoothstep(0.1, 0.6, facing);
  float depth = mix(vH > 0.0 ? 0.35 + 0.65 * pow(vH, 0.6) : 0.42, 0.8, graze);
  vec3 colour = shade(n, v, depth, coat, fur.g);
  // A coat seen edge on is a dense, bright rim of hair in the render, never a grey sheet.
  if (vH == 0.0) {
    float rim = 1.0 - smoothstep(0.1, 0.75, facing);
    colour = mix(colour, mix(uPile * 0.92, uCoat * 0.97, coat), rim * 0.85);
  }
  outColour = vec4(encode(colour) * alpha, alpha);
}`;

// Fins (FCF2): along the outline, where shells cannot show hair, each edge of the body stands up a
// thin strip of strands with tapered tips, cut from a seeded noise, so the edge reads as hair and
// not as blur. A fin shows only where the surface turns away from the eye and the strip faces it;
// elsewhere the vertex shader folds it away before a pixel is drawn.
const finVertexSource = `#version 300 es
precision highp float;
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNor;
layout(location = 2) in vec2 aFin;
layout(location = 3) in float aCoat;
layout(location = 4) in vec3 aFinN;
layout(location = 5) in vec3 aSide;
layout(location = 6) in vec3 aCentre;
uniform mat4 uModel;
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform vec2 uLength;
uniform vec2 uComb;
uniform float uReach;
${swaySource}
out vec2 vFin;
out vec3 vNor;
out vec3 vPos;
out float vCoat;
out float vWeight;
out vec3 vSeamN;
void main() {
  float len = mix(uLength.x, uLength.y, aCoat) * uReach;
  float comb = mix(uComb.x, uComb.y, aCoat);
  vec3 down = vec3(0.0, 0.0, -1.0);
  vec3 along = down - aNor * dot(down, aNor);
  float h = aFin.y;
  vec3 p = aPos + len * h * (aNor + (along * comb + sway(aPos, aNor)) * h);
  vec4 world = uModel * vec4(p, 1.0);
  vec3 v = normalize(uEye - (uModel * vec4(aCentre, 1.0)).xyz);
  vec3 n = normalize(mat3(uModel) * aFinN);
  vec3 plane = normalize(mat3(uModel) * cross(aSide, aFinN));
  float outline = 1.0 - abs(dot(n, v));
  // Only right on the outline: a fin a little inside it lies across the coat as a line of strands
  // (on the dot, one ring of them for each row of the ball).
  vWeight = smoothstep(0.66, 0.94, outline) * smoothstep(0.15, 0.5, abs(dot(plane, v)));
  vFin = aFin;
  vNor = mat3(uModel) * aNor;
  vPos = world.xyz;
  vCoat = aCoat;
  vSeamN = aNor;
  gl_Position = vWeight < 0.004 ? vec4(0.0, 0.0, 2.0, 1.0) : uViewProj * world;
}`;

const finFragmentSource = `#version 300 es
precision highp float;
in vec2 vFin;
in vec3 vNor;
in vec3 vPos;
in float vCoat;
in float vWeight;
in vec3 vSeamN;
uniform vec3 uEye;
uniform vec2 uDensity;
out vec4 outColour;
${shadeSource}

float hash(float n) {
  return fract(sin(n * 12.9898 + 4.1414) * 43758.5453);
}

// One strand a cell: its own height, its place across the cell and its lean, tapering to a point.
float strand(float x, float up, float seed, out float tint) {
  float cell = floor(x);
  float f = fract(x);
  float reach = 0.5 + 0.5 * hash(cell + seed);
  float centre = 0.3 + 0.4 * hash(cell * 1.7 + seed + 3.1) + (hash(cell * 2.3 + seed + 7.7) - 0.5) * 0.6 * up;
  float width = 0.34 * (1.0 - up / reach);
  float soft = fwidth(x) * 0.7 + 0.0001;
  tint = hash(cell * 3.1 + seed + 1.3);
  return up < reach ? 1.0 - smoothstep(width - soft, width + soft, abs(f - centre)) : 0.0;
}

void main() {
  float coat = seam(vSeamN, vCoat);
  float x = vFin.x * mix(uDensity.x, uDensity.y, coat);
  float tintA;
  float tintB;
  float a = strand(x, vFin.y, 0.0, tintA);
  float b = strand(x + 0.5, vFin.y, 19.0, tintB);
  float alpha = max(a, b) * vWeight;
  if (alpha < 0.003) discard;
  vec3 n = normalize(vNor);
  vec3 v = normalize(uEye - vPos);
  // Lit from root to tip: a fin stands on the outline, where the coat is seen edge on and bright,
  // so a shaded root would draw a dark ring round the body.
  vec3 colour = shade(n, v, mix(0.75, 1.0, vFin.y), coat, a > b ? tintA : tintB);
  // The tips catch the light from behind, as fur held up to a window does.
  colour += mix(uPile, uCoat, coat) * 0.16 * vFin.y * vFin.y;
  outColour = vec4(encode(colour) * alpha, alpha);
}`;

function compile(gl: WebGL2RenderingContext, kind: number, source: string) {
  const shader = gl.createShader(kind);
  if (!shader) throw new Error("fur: no shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  return shader;
}

interface Mesh {
  vao: WebGLVertexArrayObject;
  count: number;
}

function upload(
  gl: WebGL2RenderingContext,
  geometry: {
    positions: Float32Array;
    normals: Float32Array;
    uvs: Float32Array;
    coat: Float32Array;
    indices: Uint16Array;
  }
): Mesh {
  const { positions, normals, uvs, coat, indices } = geometry;
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  [positions, normals, uvs, coat].forEach((data, location) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(
      location,
      [3, 3, 2, 1][location] ?? 3,
      gl.FLOAT,
      false,
      0,
      0
    );
  });
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: indices.length };
}

/** The U's spine, point by point (the retired scene's path, without its doubled joins); then laid out
 * again along its length so the rings over each rounded end are spread evenly over the dome (by
 * angle, not by length), and the tip closes in small, even steps instead of one coarse cone. */
function spine() {
  const { bowl: r, radius } = form;
  const step = 0.02;
  const points: [number, number][] = [];
  const add = (x: number, z: number) => {
    const last = points.at(-1);
    if (!last || Math.hypot(x - last[0], z - last[1]) > 0.008)
      points.push([x, z]);
  };
  for (let z = form.left; z > 0; z -= step) add(-r, z);
  const n = Math.floor((Math.PI * r) / step);
  for (let i = 0; i <= n; i += 1) {
    const a = Math.PI + (Math.PI * i) / n;
    add(r * Math.cos(a), r * Math.sin(a));
  }
  for (let z = step; z < form.right; z += step) add(r, z);
  const lengths = [0];
  for (let i = 1; i < points.length; i += 1) {
    const [ax, az] = points[i - 1] ?? [0, 0];
    const [bx, bz] = points[i] ?? [0, 0];
    lengths.push((lengths[i - 1] ?? 0) + Math.hypot(bx - ax, bz - az));
  }
  const total = lengths.at(-1) ?? 1;
  // The places along the spine: a dome's worth of rings at each end, evenly by angle, and the
  // spine's own step between.
  const dome = 12;
  const ends: number[] = [];
  for (let k = 0; k <= dome; k += 1)
    ends.push(radius * (1 - Math.cos((k / dome) * (Math.PI / 2))));
  const middle: number[] = [];
  const inner = Math.max(1, Math.round((total - 2 * radius) / step));
  for (let k = 1; k < inner; k += 1)
    middle.push(radius + ((total - 2 * radius) * k) / inner);
  const places = [
    ...ends,
    ...middle,
    // The far end, from its shoulder to its tip.
    ...ends.map((_, k) => total - (ends[dome - k] ?? 0)),
  ];
  let segment = 0;
  return places.map((at): [number, number] => {
    while (segment < points.length - 2 && (lengths[segment + 1] ?? 0) < at)
      segment += 1;
    const [ax, az] = points[segment] ?? [0, 0];
    const [bx, bz] = points[segment + 1] ?? [0, 0];
    const from = lengths[segment] ?? 0;
    const span = (lengths[segment + 1] ?? from) - from || 1;
    const t = Math.min(1, Math.max(0, (at - from) / span));
    return [ax + (bx - ax) * t, az + (bz - az) * t];
  });
}

function gap(a: Vec3 | undefined, b: Vec3 | undefined) {
  return a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : 0;
}

/** The U as a mesh: rings round the spine, the ends closed. Its texture coordinates are length
 * along the spine and the share of the way round. */
function buildU() {
  const path = spine();
  const around = 44;
  const { radius, flat } = form;
  const lengths = [0];
  for (let i = 1; i < path.length; i += 1) {
    const [ax, az] = path[i - 1] ?? [0, 0];
    const [bx, bz] = path[i] ?? [0, 0];
    lengths.push((lengths[i - 1] ?? 0) + Math.hypot(bx - ax, bz - az));
  }
  const total = lengths.at(-1) ?? 1;
  const rings = path.length;
  const ring: Vec3[][] = [];
  const tangents: [number, number][] = [];
  for (let i = 0; i < rings; i += 1) {
    const prev = path[Math.max(0, i - 1)] ?? [0, 0];
    const next = path[Math.min(rings - 1, i + 1)] ?? [0, 0];
    let tx = next[0] - prev[0];
    let tz = next[1] - prev[1];
    const tl = Math.hypot(tx, tz) || 1;
    tx /= tl;
    tz /= tl;
    tangents.push([tx, tz]);
    const at = lengths[i] ?? 0;
    const d = Math.min(at, total - at);
    let scale =
      d < radius ? Math.sqrt(Math.max(0, 1 - ((radius - d) / radius) ** 2)) : 1;
    scale = Math.max(scale, 0.02);
    const [cx, cz] = path[i] ?? [0, 0];
    const points: Vec3[] = [];
    // The coat's under-fur is part of the body: the two broad faces stand a little proud, as a
    // stuffed pillow's do. It is one smooth cross-section (a rounded, slightly squared ellipse),
    // never a step laid on along the normals: a step is a wall the shells cannot cover, and it
    // showed as dark marks and two split lobes at the tops of the arms (the founder,
    // 2026-11-17). Over the rounded ends it closes with the rest of the ring.
    const deep = (radius * flat + form.coat) * scale;
    const wide = radius * scale;
    for (let j = 0; j < around; j += 1) {
      const theta = (j / around) * Math.PI * 2;
      const cosine = Math.cos(theta);
      const sine = Math.sin(theta);
      const c = Math.sign(cosine) * Math.abs(cosine) ** form.square * wide;
      const s = Math.sign(sine) * Math.abs(sine) ** form.square * deep;
      points.push([cx + tz * c, s, cz - tx * c]);
    }
    ring.push(points);
  }
  const normals = smoothNormals(ring, path, tangents);
  // The white coat on the two broad faces, the orange pile round the edge, with the soft seam a
  // stitched plush has.
  const coat = normals.map((row) =>
    row.map((n) => {
      const { from, to } = form.seam;
      const t = Math.min(1, Math.max(0, (Math.abs(n[1]) - from) / (to - from)));
      return t * t * (3 - 2 * t);
    })
  );
  // The strand pattern runs along the surface, not the spine: over a rounded end the surface
  // travels much further than the spine does, and a pattern laid by the spine would stretch into
  // streaks at the tip. Measured down both sides of the ring, so the bowl keeps its spine length.
  const along = [0];
  for (let i = 1; i < rings; i += 1) {
    const outer = gap(ring[i]?.[0], ring[i - 1]?.[0]);
    const inner = gap(ring[i]?.[around / 2], ring[i - 1]?.[around / 2]);
    along.push((along[i - 1] ?? 0) + (outer + inner) / 2);
  }
  const middle = Math.floor(rings / 2);
  const positions: number[] = [];
  const normalData: number[] = [];
  const uvs: number[] = [];
  const weights: number[] = [];
  const indices: number[] = [];
  const index = (i: number, j: number) => i * (around + 1) + j;
  for (let i = 0; i < rings; i += 1) {
    for (let j = 0; j <= around; j += 1) {
      positions.push(...(ring[i]?.[j % around] ?? [0, 0, 0]));
      normalData.push(...(normals[i]?.[j % around] ?? [0, 0, 1]));
      weights.push(coat[i]?.[j % around] ?? 0);
      uvs.push(along[i] ?? 0, j / around);
    }
  }
  for (let i = 0; i < rings - 1; i += 1) {
    for (let j = 0; j < around; j += 1) {
      const a = index(i, j);
      const b = index(i + 1, j);
      const c = index(i + 1, j + 1);
      const d = index(i, j + 1);
      // Counter-clockwise seen from outside, so the outside is the front.
      indices.push(a, c, b, a, d, c);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normalData),
    uvs: new Float32Array(uvs),
    coat: new Float32Array(weights),
    indices: new Uint16Array(indices),
    // The way round a whole ring, so the pattern's strands are as wide round it as along it.
    around: Array.from({ length: around }, (_, j) =>
      gap(ring[middle]?.[j], ring[middle]?.[(j + 1) % around])
    ).reduce((sum, step) => sum + step, 0),
    // Fins stand on every third ring: a spine step is short, and the hair hides the chord.
    grid: { rows: rings, columns: around + 1, step: 3 },
  };
}

/** Smooth normals for a tube of rings, summed from the faces round each point, each ring closed
 * on itself, pointing away from the spine; at the very ends, along it. */
function smoothNormals(
  ring: Vec3[][],
  path: [number, number][],
  tangents: [number, number][]
) {
  const rings = ring.length;
  const around = ring[0]?.length ?? 0;
  const sums: Vec3[][] = ring.map((points) =>
    points.map((): Vec3 => [0, 0, 0])
  );
  const addFace = (
    a: [number, number],
    b: [number, number],
    c: [number, number]
  ) => {
    const pa = ring[a[0]]?.[a[1]];
    const pb = ring[b[0]]?.[b[1]];
    const pc = ring[c[0]]?.[c[1]];
    if (!pa || !pb || !pc) return;
    const u: Vec3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const v: Vec3 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const n: Vec3 = [
      u[1] * v[2] - u[2] * v[1],
      u[2] * v[0] - u[0] * v[2],
      u[0] * v[1] - u[1] * v[0],
    ];
    for (const [ri, rj] of [a, b, c]) {
      const target = sums[ri]?.[rj];
      if (!target) continue;
      target[0] += n[0];
      target[1] += n[1];
      target[2] += n[2];
    }
  };
  for (let i = 0; i < rings - 1; i += 1) {
    for (let j = 0; j < around; j += 1) {
      const k = (j + 1) % around;
      addFace([i, j], [i + 1, j], [i + 1, k]);
      addFace([i, j], [i + 1, k], [i, k]);
    }
  }
  return sums.map((row, i) => {
    const [cx, cz] = path[i] ?? [0, 0];
    const [tx, tz] = tangents[i] ?? [0, 1];
    return row.map((raw, j): Vec3 => {
      if (i === 0) return [-tx, 0, -tz];
      if (i === rings - 1) return [tx, 0, tz];
      const p = ring[i]?.[j] ?? [0, 0, 0];
      const out: Vec3 = [p[0] - cx, p[1], p[2] - cz];
      let n: Vec3 = Math.hypot(...raw) < 1e-9 ? out : raw;
      n = normalise(n);
      if (n[0] * out[0] + n[1] * out[1] + n[2] * out[2] < 0)
        n = [-n[0], -n[1], -n[2]];
      return n;
    });
  });
}

/** A ball, for the dot. */
function buildBall(radius: number) {
  const rows = 22;
  const columns = 32;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= rows; i += 1) {
    const phi = (i / rows) * Math.PI;
    for (let j = 0; j <= columns; j += 1) {
      const theta = (j / columns) * Math.PI * 2;
      const n: Vec3 = [
        Math.sin(phi) * Math.cos(theta),
        Math.sin(phi) * Math.sin(theta),
        Math.cos(phi),
      ];
      positions.push(n[0] * radius, n[1] * radius, n[2] * radius);
      normals.push(...n);
      uvs.push(j / columns, i / rows);
    }
  }
  for (let i = 0; i < rows; i += 1) {
    for (let j = 0; j < columns; j += 1) {
      const a = i * (columns + 1) + j;
      const b = a + columns + 1;
      indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    coat: new Float32Array(positions.length / 3),
    indices: new Uint16Array(indices),
    grid: { rows: rows + 1, columns: columns + 1, step: 1 },
  };
}

/** The fins: for each edge of the body's grid (round each ring, and along the body every
 * `step` rings), a strip from the surface out to the fur's tips, two triangles, drawn without
 * indices. Each carries the edge's own normal, direction and centre, so the vertex shader can
 * fold away the fins that are not on the outline; and a seeded offset, so no two strips repeat. */
function buildFins(geometry: {
  positions: Float32Array;
  normals: Float32Array;
  coat: Float32Array;
  grid: { rows: number; columns: number; step: number };
}) {
  const { positions, normals, coat, grid } = geometry;
  const point = (k: number): Vec3 => [
    positions[k * 3] ?? 0,
    positions[k * 3 + 1] ?? 0,
    positions[k * 3 + 2] ?? 0,
  ];
  const normal = (k: number): Vec3 => [
    normals[k * 3] ?? 0,
    normals[k * 3 + 1] ?? 0,
    normals[k * 3 + 2] ?? 1,
  ];
  const edges: [number, number][] = [];
  const at = (i: number, j: number) => i * grid.columns + j;
  for (let i = 0; i < grid.rows; i += grid.step)
    for (let j = 0; j < grid.columns - 1; j += 1) {
      edges.push([at(i, j), at(i, j + 1)]);
      if (i + grid.step < grid.rows)
        edges.push([at(i, j), at(i + grid.step, j)]);
    }
  const data: number[] = [];
  let seed = 11;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (const [a, b] of edges) {
    const pa = point(a);
    const pb = point(b);
    const length = Math.hypot(pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]);
    if (length < 1e-5) continue;
    const na = normal(a);
    const nb = normal(b);
    const finNormal = normalise([na[0] + nb[0], na[1] + nb[1], na[2] + nb[2]]);
    const side: Vec3 = [
      (pb[0] - pa[0]) / length,
      (pb[1] - pa[1]) / length,
      (pb[2] - pa[2]) / length,
    ];
    const centre: Vec3 = [
      (pa[0] + pb[0]) / 2,
      (pa[1] + pb[1]) / 2,
      (pa[2] + pb[2]) / 2,
    ];
    const offset = random() * 64;
    const corner = (k: number, p: Vec3, n: Vec3, u: number, up: number) => {
      data.push(...p, ...n, offset + u, up, coat[k] ?? 0);
      data.push(...finNormal, ...side, ...centre);
    };
    const quad: [number, Vec3, Vec3, number, number][] = [
      [a, pa, na, 0, 0],
      [b, pb, nb, length, 0],
      [b, pb, nb, length, 1],
      [a, pa, na, 0, 0],
      [b, pb, nb, length, 1],
      [a, pa, na, 0, 1],
    ];
    for (const [k, p, n, u, up] of quad) corner(k, p, n, u, up);
  }
  return new Float32Array(data);
}

/** The fins on the GPU: 18 numbers a corner (position, normal, strand place and height, coat,
 * the edge's normal, direction and centre). */
function uploadFins(gl: WebGL2RenderingContext, data: Float32Array) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  const stride = 18 * 4;
  const layout: [number, number, number][] = [
    [0, 3, 0],
    [1, 3, 3],
    [2, 2, 6],
    [3, 1, 8],
    [4, 3, 9],
    [5, 3, 12],
    [6, 3, 15],
  ];
  for (const [location, size, offset] of layout) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, stride, offset * 4);
  }
  gl.bindVertexArray(null);
  return { vao, count: data.length / 18 };
}

let pattern: Uint8Array | null = null;
const patternSize = 256;

/** The strand pattern every shell is cut from, made once: a jittered grid of 64 by 64 strands,
 * each a cone (red: how high it reaches at each point), grouped into clumps; green tints each
 * strand a little. Seeded, so every visit sees the same coat. */
function strandPattern() {
  if (pattern) return pattern;
  const size = patternSize;
  const cells = 64;
  const cell = size / cells;
  const data = new Uint8Array(size * size * 4);
  let seed = 7;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Clumps: a coarse field of heights, wrapped so the pattern tiles.
  const clumpCells = 8;
  const clump = Array.from(
    { length: clumpCells * clumpCells },
    () => 0.6 + random() * 0.4
  );
  const clumpAt = (x: number, y: number) => {
    const fx = (x / size) * clumpCells;
    const fy = (y / size) * clumpCells;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const at = (cx: number, cy: number) =>
      clump[
        (((cy % clumpCells) + clumpCells) % clumpCells) * clumpCells +
          (((cx % clumpCells) + clumpCells) % clumpCells)
      ] ?? 1;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    return (
      (at(x0, y0) * (1 - sx) + at(x0 + 1, y0) * sx) * (1 - sy) +
      (at(x0, y0 + 1) * (1 - sx) + at(x0 + 1, y0 + 1) * sx) * sy
    );
  };
  for (let cy = 0; cy < cells; cy += 1) {
    for (let cx = 0; cx < cells; cx += 1) {
      const x = (cx + 0.15 + random() * 0.7) * cell;
      const y = (cy + 0.15 + random() * 0.7) * cell;
      const height = (0.4 + random() * 0.6) * clumpAt(x, y);
      const reach = cell * (0.55 + random() * 0.25);
      const tint = Math.round(random() * 255);
      for (let dy = Math.floor(-reach); dy <= Math.ceil(reach); dy += 1) {
        for (let dx = Math.floor(-reach); dx <= Math.ceil(reach); dx += 1) {
          const px = Math.floor(x + dx);
          const py = Math.floor(y + dy);
          const distance = Math.hypot(px + 0.5 - x, py + 0.5 - y) / reach;
          if (distance >= 1) continue;
          const value = Math.round(height * (1 - distance) * 255);
          const at =
            ((((py % size) + size) % size) * size +
              (((px % size) + size) % size)) *
            4;
          if (value > (data[at] ?? 0)) {
            data[at] = value;
            data[at + 1] = tint;
          }
        }
      }
    }
  }
  pattern = data;
  return data;
}

function perspective(fovy: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovy / 2);
  const m = new Float32Array(16);
  m[0] = f;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

function orthographic(half: number, near: number, far: number): Mat4 {
  const m = new Float32Array(16);
  m[0] = 1 / half;
  m[5] = 1 / half;
  m[10] = -2 / (far - near);
  m[14] = -(far + near) / (far - near);
  m[15] = 1;
  return m;
}

function lookAt(eye: Vec3, target: Vec3): Mat4 {
  const f = normalise([
    target[0] - eye[0],
    target[1] - eye[1],
    target[2] - eye[2],
  ]);
  const up: Vec3 = [0, 0, 1];
  const s = normalise([
    f[1] * up[2] - f[2] * up[1],
    f[2] * up[0] - f[0] * up[2],
    f[0] * up[1] - f[1] * up[0],
  ]);
  const u: Vec3 = [
    s[1] * f[2] - s[2] * f[1],
    s[2] * f[0] - s[0] * f[2],
    s[0] * f[1] - s[1] * f[0],
  ];
  const m = new Float32Array(16);
  m.set([s[0], u[0], -f[0], 0, s[1], u[1], -f[1], 0, s[2], u[2], -f[2], 0]);
  m[12] = -(s[0] * eye[0] + s[1] * eye[1] + s[2] * eye[2]);
  m[13] = -(u[0] * eye[0] + u[1] * eye[1] + u[2] * eye[2]);
  m[14] = f[0] * eye[0] + f[1] * eye[1] + f[2] * eye[2];
  m[15] = 1;
  return m;
}

function multiply(a: Mat4, b: Mat4): Mat4 {
  const m = new Float32Array(16);
  for (let column = 0; column < 4; column += 1)
    for (let row = 0; row < 4; row += 1) {
      let sum = 0;
      for (let k = 0; k < 4; k += 1)
        sum += (a[k * 4 + row] ?? 0) * (b[column * 4 + k] ?? 0);
      m[column * 4 + row] = sum;
    }
  return m;
}

function normalise(v: Vec3): Vec3 {
  const length = Math.hypot(...v) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

/** Turn about z by `yaw`, then lean about x by `lean` (radians), as the scene's pivot does; an
 * optional roll about y for the dot. */
export function rotation(yaw: number, lean: number, roll = 0): Mat4 {
  const cz = Math.cos(yaw);
  const sz = Math.sin(yaw);
  const cx = Math.cos(lean);
  const sx = Math.sin(lean);
  const z = new Float32Array([
    cz,
    sz,
    0,
    0,
    -sz,
    cz,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    1,
  ]);
  const x = new Float32Array([
    1,
    0,
    0,
    0,
    0,
    cx,
    sx,
    0,
    0,
    -sx,
    cx,
    0,
    0,
    0,
    0,
    1,
  ]);
  const cy = Math.cos(roll);
  const sy = Math.sin(roll);
  const y = new Float32Array([
    cy,
    0,
    -sy,
    0,
    0,
    1,
    0,
    0,
    sy,
    0,
    cy,
    0,
    0,
    0,
    0,
    1,
  ]);
  return multiply(x, multiply(y, z));
}

interface FurBody {
  /** Draws one picture with the body turned by `model`; `shells` is how many to draw; `time`
   * in seconds sets the fur's sway (hold it still for no sway). */
  draw(model: Mat4, shells: number, time?: number): void;
  /** Sets the drawing size in pixels. */
  resize(pixels: number): void;
  /** True once the shaders are ready, so the first draw blocks nothing. */
  ready(): boolean;
  lost(): boolean;
  /** True when the GPU names itself as one known to hold the full coat (a computer's discrete or
   * Apple GPU); an unnamed or unknown one starts at the lightest coat and earns more (FCF1). */
  known: boolean;
}

interface BodyOptions {
  kind: "u" | "ball";
  /** The U's camera, from the scene. */
  camera?: { eye: Vec3; target: Vec3; fovy: number };
  antialias: boolean;
}

/** GPUs that hold the full coat on a computer: Apple's, and the discrete and recent integrated
 * ones by name. Anything else, a masked name included, is unknown. */
const knownGpu =
  /apple (m\d|gpu)|nvidia|geforce|quadro|rtx|radeon (pro|rx)|intel.*(iris|arc|xe)/iu;

/** One furred body on its own canvas. */
export function createFurBody(
  canvas: HTMLCanvasElement,
  options: BodyOptions
): FurBody {
  const found = canvas.getContext("webgl2", {
    alpha: true,
    premultipliedAlpha: true,
    antialias: options.antialias,
    depth: true,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: "default",
    // A browser drawing WebGL in software cannot turn fur at the display's rate: it gets the still.
    failIfMajorPerformanceCaveat: true,
  });
  if (!found) throw new Error("fur: no WebGL2");
  const gl: WebGL2RenderingContext = found;
  // Some browsers hand a software renderer over anyway; it cannot turn fur either.
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const renderer = String(
    gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? ""
  );
  if (/swiftshader|llvmpipe|softpipe|software|basic render/iu.test(renderer))
    throw new Error("fur: software WebGL");
  let contextLost = false;
  canvas.addEventListener("webglcontextlost", (event) => {
    event.preventDefault();
    contextLost = true;
  });

  const parallel = gl.getExtension("KHR_parallel_shader_compile");
  function link(vertex: string, fragment: string) {
    const program = gl.createProgram();
    const vs = compile(gl, gl.VERTEX_SHADER, vertex);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragment);
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    return { program, vs, fs };
  }
  const shells = link(vertexSource, fragmentSource);
  const fins = link(finVertexSource, finFragmentSource);

  const ball = options.kind === "ball";
  const geometry = ball ? { ...buildBall(0.74), around: 1 } : buildU();
  const mesh = upload(gl, geometry);
  const finMesh = uploadFins(gl, buildFins(geometry));
  const { around } = geometry;

  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    patternSize,
    patternSize,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    strandPattern()
  );
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(
    gl.TEXTURE_2D,
    gl.TEXTURE_MIN_FILTER,
    gl.LINEAR_MIPMAP_LINEAR
  );
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
  if (anisotropy)
    gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 4);

  const camera = options.camera;
  const eye: Vec3 = camera ? camera.eye : [0, -6, 0];
  const viewProj = camera
    ? multiply(
        perspective(camera.fovy, 1, 20),
        lookAt(camera.eye, camera.target)
      )
    : multiply(orthographic(1, 1, 12), lookAt(eye, [0, 0, 0]));

  let linked = false;
  const uniforms = new Map<string, WebGLUniformLocation | null>();
  const where = (program: WebGLProgram, name: string) => {
    const key = `${program === fins.program ? "f" : "s"}:${name}`;
    if (!uniforms.has(key))
      uniforms.set(key, gl.getUniformLocation(program, name));
    return uniforms.get(key) ?? null;
  };

  const centre: Vec3 = [0, 0, 0.1];
  const directions = new Float32Array(
    look.lights.flatMap((light) =>
      normalise([
        light.at[0] - centre[0],
        light.at[1] - centre[1],
        light.at[2] - centre[2],
      ])
    )
  );
  const colours = new Float32Array(
    look.lights.flatMap((light) =>
      light.colour.map((c) => c * light.power * 0.92)
    )
  );

  /** The uniforms both programs share: the camera, the fur's lengths and the light. */
  function common(program: WebGLProgram) {
    gl.useProgram(program);
    gl.uniform3f(where(program, "uEye"), ...eye);
    gl.uniformMatrix4fv(where(program, "uViewProj"), false, viewProj);
    // Lengths and combs for the pile and the coat: a short, dense plush pile, not hair (the
    // founder, 2026-11-17: "smaller way smaller so looks natural"). The dot's pile is a little
    // longer, as the scene's is.
    gl.uniform2f(where(program, "uLength"), ball ? 0.085 : 0.019, 0.027);
    gl.uniform2f(where(program, "uComb"), ball ? 0.25 : 0.15, 0.4);
    // How far the tips sway, as a share of their length.
    gl.uniform1f(where(program, "uSway"), 0.4);
    gl.uniform1f(where(program, "uGain"), 1.25);
    gl.uniform2f(
      where(program, "uSeam"),
      ball ? 0 : form.seam.from,
      ball ? 0 : form.seam.to
    );
    gl.uniform3fv(where(program, "uLightDir[0]"), directions);
    gl.uniform3fv(where(program, "uLightCol[0]"), colours);
    gl.uniform3fv(where(program, "uSky"), new Float32Array(look.sky));
    gl.uniform3fv(where(program, "uCoat"), new Float32Array(look.coat));
    gl.uniform3fv(where(program, "uCoatRoot"), new Float32Array(look.coatRoot));
    gl.uniform3fv(where(program, "uPile"), new Float32Array(look.pile));
    gl.uniform3fv(where(program, "uPileRoot"), new Float32Array(look.pileRoot));
    gl.uniform3fv(where(program, "uSheen"), new Float32Array(look.sheen));
  }

  function finishLink() {
    for (const { program, vs, fs } of [shells, fins])
      if (!gl.getProgramParameter(program, gl.LINK_STATUS))
        throw new Error(
          `fur: ${gl.getProgramInfoLog(program) ?? ""} ${gl.getShaderInfoLog(fs) ?? ""} ${gl.getShaderInfoLog(vs) ?? ""}`
        );
    common(fins.program);
    // Fins a little shorter than the shells (the founder, 2026-11-17: "the hairs are bit too long so
    // look weird towards the end"), so the outline is a soft fuzz and no strand stands out; strands
    // per unit for the pile and the coat.
    gl.uniform1f(where(fins.program, "uReach"), 0.8);
    gl.uniform2f(
      where(fins.program, "uDensity"),
      ball ? 80 : 230,
      ball ? 80 : 190
    );
    common(shells.program);
    gl.uniform1i(where(shells.program, "uFur"), 0);
    // Strands per unit for the pile and the coat, and the way round the U in units.
    gl.uniform2f(where(shells.program, "uScale"), ball ? 1.1 : 3.6, 3.6);
    gl.uniform1f(where(shells.program, "uAround"), around);
    gl.uniform1f(where(shells.program, "uTriplanar"), ball ? 1 : 0);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.clearColor(0, 0, 0, 0);
    linked = true;
  }

  return {
    known: knownGpu.test(renderer),
    ready() {
      if (linked) return true;
      if (
        parallel &&
        [shells, fins].some(
          ({ program }) =>
            !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)
        )
      )
        return false;
      finishLink();
      return true;
    },
    lost: () => contextLost || gl.isContextLost(),
    resize(pixels) {
      if (canvas.width !== pixels) {
        canvas.width = pixels;
        canvas.height = pixels;
      }
    },
    draw(model, count, time = 0) {
      if (!linked || contextLost) return;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.useProgram(shells.program);
      gl.bindVertexArray(mesh.vao);
      gl.uniformMatrix4fv(where(shells.program, "uModel"), false, model);
      gl.uniform1f(where(shells.program, "uTime"), time);
      // The body, opaque, writing depth; then the shells over it, root to tip, blended.
      gl.enable(gl.CULL_FACE);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.uniform1f(where(shells.program, "uShells"), 0);
      gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
      gl.enable(gl.BLEND);
      gl.depthMask(false);
      gl.uniform1f(where(shells.program, "uShells"), count);
      gl.drawElementsInstanced(
        gl.TRIANGLES,
        mesh.count,
        gl.UNSIGNED_SHORT,
        0,
        count
      );
      // The fins on the outline, both sides of each strip.
      gl.disable(gl.CULL_FACE);
      gl.useProgram(fins.program);
      gl.bindVertexArray(finMesh.vao);
      gl.uniformMatrix4fv(where(fins.program, "uModel"), false, model);
      gl.uniform1f(where(fins.program, "uTime"), time);
      gl.drawArrays(gl.TRIANGLES, 0, finMesh.count);
      gl.bindVertexArray(null);
    },
  };
}
