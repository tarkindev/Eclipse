'use strict';

/* global eclipse, mainColor */
/* exported Cosmos */

// Draws the flight (voyage.js) with WebGL: the sky, the genres' eclipses, an
// album's planet wrapped in its cover, the ship, and an album's ground with its
// songs. What's where, and every shape's corners, come from Blood (flight.js);
// here it only gets its light. Everything is black, white and gray but for what
// covers bring.
const Cosmos = (() => {
  const ROW = 20;       // numbers for each thing in the sky
  const AT_ONCE = 6;    // covers being fetched at a time
  const GRAY = [0.46, 0.46, 0.46];

  // ------------------------------------------------------------ the light
  const HEAD = '#version 300 es\nprecision highp float;\n';
  const NOISE = `
    float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }`;
  const PROGRAMS = {
    // The sky behind it all: a faint band in the galaxy, a lit horizon on an album's ground.
    sky: [`in vec2 a; out vec3 way; uniform vec3 right, up, ahead; uniform vec2 wide;
      void main() { way = ahead + right * a.x * wide.x + up * a.y * wide.y; gl_Position = vec4(a, 1., 1.); }`,
    `in vec3 way; out vec4 o; uniform vec3 tint, day; uniform float ground; ${NOISE}
      void main() { vec3 w = normalize(way); vec3 c;
        if (ground > .5) { float e = max(w.z, 0.); float s = max(dot(w, day), 0.);
          c = tint * (.3 * exp(-e * 7.) + .05 * exp(-e * 2.)) + vec3(.09) * pow(s, 24.) + tint * .18 * pow(s, 5.) * exp(-e * 3.); }
        else { vec3 n = normalize(vec3(.35, .25, .9)); float b = dot(w, n); vec3 q = w * 3.1;
          float m = noise(q.xy + q.z) * .6 + noise(q.yz * 2.3 - q.x) * .4; c = vec3(.034) * exp(-b * b * 22.) * smoothstep(.2, .85, m); }
        c += (hash(gl_FragCoord.xy) - .5) / 255.; o = vec4(max(c, 0.), 1.); }`],
    stars: [`in vec3 p; in vec2 u; uniform mat4 see; uniform float scale, ground; out float b;
      void main() { gl_Position = see * vec4(p * 1000., 1.); gl_Position.z = gl_Position.w * .99999; gl_PointSize = u.x * scale;
        b = u.y * (ground > .5 ? smoothstep(.0, .35, p.z) * .8 : 1.); }`,
    `in float b; out vec4 o; void main() { float d = length(gl_PointCoord - .5) * 2.; o = vec4(vec3(b * smoothstep(1., .25, d)), 0.); }`],
    orbits: [`in vec3 p; in vec2 u; uniform mat4 see; uniform vec3 cam; out float far; out float k;
      void main() { vec3 d = p - cam; far = length(d); k = u.x; gl_Position = see * vec4(d, 1.); }`,
    `in float far; in float k; out vec4 o; uniform float lit;
      void main() { float a = .26 * exp(-far / 3600.) * smoothstep(60., 520., far); if (abs(k - lit) < .5) a *= 2.2; o = vec4(vec3(a), 0.); }`],
    dust: [`in vec3 p; in vec2 u; uniform mat4 see; uniform vec3 cam, moved; uniform float box; out float b;
      void main() { vec3 d = mod(p * box - cam, box) - box * .5; float fast = length(moved); vec3 tail = moved * min(.05, 26. / max(fast, 1.));
        d -= tail * u.x; b = u.y * (1. - u.x) * smoothstep(box * .5, box * .18, length(d)) * smoothstep(14., 190., fast) * .5; gl_Position = see * vec4(d, 1.); }`,
    `in float b; out vec4 o; void main() { o = vec4(vec3(b), 0.); }`],
    // Spheres: one square each, turned to you, with the sphere worked out for every pixel. Inside its light or its ring, the square is the window.
    body: [`in vec2 a; uniform mat4 see; uniform vec3 at; uniform vec3 right, up, ahead; uniform vec2 wide; uniform float r, pad; out vec3 way; flat out vec3 s, t;
      void main() { float d = length(at); vec3 f = at / d; s = normalize(cross(f, abs(f.z) > .95 ? vec3(0, 1, 0) : vec3(0, 0, 1))); t = cross(s, f); float R = pad * r;
        if (d * d < R * R * 1.3) { way = ahead + right * a.x * wide.x + up * a.y * wide.y; gl_Position = vec4(a, 0., 1.); return; }
        float h = R * d / sqrt(d * d - R * R); way = at + (s * a.x + t * a.y) * h; gl_Position = see * vec4(way, 1.); }`,
    `in vec3 way; flat in vec3 s, t; out vec4 o; uniform mat4 see; uniform vec3 at, light, axis, side, tint; uniform float r, rating, haze, seed, extra, kind, lod, px, has, time, marked; uniform sampler2D art; ${NOISE}
      float depth(vec3 p) { vec4 q = see * vec4(p, 1.); return clamp(q.z / q.w * .5 + .5, 0., 1.); }
      vec3 planet(vec3 n, vec3 v, float day) {
        float la = dot(n, axis); float lo = atan(dot(n, cross(axis, side)), dot(n, side)) / 2.0943951; // three times round
        vec2 uv = vec2(fract(lo), .5 - asin(clamp(la, -1., 1.)) * .5);
        vec2 e = min(uv, 1. - uv); float land = smoothstep(0., .07, e.x) * smoothstep(0., .1, e.y) * has;
        vec3 c = mix(tint * .5 + .03, textureLod(art, clamp(uv, 0., 1.), lod).rgb, land);
        float near = smoothstep(50., 260., px); float groove = sin(la * 210.) * .5 + sin(la * 97. + seed * 9.) * .5; c *= 1. + groove * .07 * near;
        // Light catches the grooves along a line from pole to pole, as it does on a record.
        vec3 t = normalize(cross(axis, n) + 1e-5); vec3 hv = normalize(light - v); float s = pow(max(0., 1. - pow(dot(t, hv), 2.)), 30.) * pow(max(dot(n, hv), 0.), 3.);
        c = c * (.05 + 1.05 * day + .2 * max(dot(n, -v), 0.)) + vec3(.16) * s * day; // a little light from where you are, so no cover is only an edge
        float rim = pow(1. - max(dot(n, -v), 0.), 3.2); return c + (tint * .8 + .12) * rim * (.06 + day) * .8; }
      void main() {
        vec3 v = normalize(way); float b = max(dot(v, at), 0.); vec3 by = v * b - at; float m = length(by); vec2 turn = normalize(vec2(dot(v, s), dot(v, t)) + 1e-6); vec2 flat_ = turn * m / r; float x = m / r; float soft = max(fwidth(m), 1e-5);
        float disc = smoothstep(r + soft, r - soft, m); float t = b - sqrt(max(r * r - m * m, 0.)); vec3 c = vec3(0.); float a = 0.; gl_FragDepth = 1.;
        if (kind == 1.) { // a genre: black, with its light behind it
          float e = max(x - 1., 0.); float love = max(extra, 0.);
          float rays = noise(turn * 2.6 + seed * 40.) * .6 + noise(turn * 7. - seed * 17. + e * .3) * .4;
          float glow = exp(-e * 24.) * .95 + exp(-e * 4.2) * .34 + pow(rays, 2.2) * exp(-e * (2.3 - love)) * (.34 + .3 * love);
          float bead = exp(-pow(length(flat_ - 1.01 * vec2(cos(seed * 6.283), sin(seed * 6.283))) * 7., 2.)) * .55;
          if (extra < 0.) { glow = exp(-e * 30.) * .8 + exp(-e * 5.) * .16 + smoothstep(.02, .0, abs(x - 1.42)) * .5; bead = 0.; }
          c = vec3(glow + bead) * (1. - disc) * smoothstep(5., 2.8, x) * smoothstep(-.7, .25, dot(v, at) / length(at)) * (1. + marked * .25); a = disc;
          if (disc > .5) gl_FragDepth = depth(v * b);
        } else if (kind == 2. || kind == 3.) { // what's on: a white moon, and the light that goes along with the song
          vec3 n = (v * t - at) / r; float day = kind == 3. ? 1. : smoothstep(-.2, .7, dot(n, light)) * .95 + .05;
          c = vec3(.96 * day) * disc + vec3(exp(-max(x - 1., 0.) * 2.4) * .3) * (1. - disc) * smoothstep(4., 1.6, x); a = disc;
          gl_FragDepth = disc > .5 ? depth(v * t) : depth(at);
        } else {
          vec3 n = normalize(v * t - at); float day = smoothstep(-.14, .62, dot(n, light));
          if (disc > 0.) { c = planet(n, v, day) * disc; a = disc; }
          vec3 edge = normalize(v * b - at); float lit = smoothstep(-.35, .7, dot(edge, light));
          c += (tint * .75 + .1) * exp(-max(x - 1., 0.) * 13.) * (1. - disc) * (.1 + .75 * lit);
          c += vec3(.7) * marked * smoothstep(soft * 2.2 / r, 0., abs(x - 1.1)) ;
          if (disc > .5) gl_FragDepth = depth(v * t);
          if (rating >= 9.) { // the best have a ring, which is a record
            float k = dot(v, axis); float rt = dot(at, axis) / (abs(k) < 1e-4 ? 1e-4 : k); vec3 p = v * rt - at; float q = length(p) / r; float fw = fwidth(q);
            if (rt > 0. && (disc < .5 || rt < t)) { float on = smoothstep(1.42 - fw, 1.42 + fw, q) * smoothstep(2.12 + fw, 2.12 - fw, q);
              float g = .55 + .3 * sin(q * 90.) * smoothstep(.05, .01, fw) + .25 * smoothstep(.02, .0, abs(q - 1.78) - .01);
              float sh = dot(p, light) < 0. ? smoothstep(.9, 1.08, length(p - light * dot(p, light)) / r) : 1.;
              vec3 rc = (tint * .5 + .34) * g * (.12 + .88 * sh); float ra = on * .62 * smoothstep(.0, .12, abs(k)); c = mix(c, rc, ra); a = max(a, ra); if (ra > .3) gl_FragDepth = depth(v * rt); } }
          float dim = (rating > 0. ? 1. : .62) * haze; c *= dim;
        }
        if (max(c.r, max(c.g, c.b)) + a < .004) discard; o = vec4(c, a); }`],
    // The ship and its cockpit.
    solid: [`in vec3 p, n; in vec2 u; uniform mat4 see; uniform vec3 at, r, f, t, cam; uniform float flame, squeeze; out vec3 nn, w; out vec2 m; out vec3 own;
      void main() { vec3 q = p; if (u.x > 2.5) { q.y = -4.5 + (q.y + 4.5) * flame; q.xz *= .55 + .45 * min(flame, 1.); } q.x *= squeeze; own = q;
        w = r * q.x + f * q.y + t * q.z + at - cam; nn = r * n.x + f * n.y + t * n.z; m = u; gl_Position = see * vec4(w, 1.); }`,
    `in vec3 nn, w, own; in vec2 m; out vec4 o; uniform vec3 light, tint; uniform float flame, inside, time; ${NOISE}
      void main() { vec3 n = normalize(nn), v = normalize(w);
        if (m.x > 2.5) { float k = clamp((-4.5 - own.y) / max(6.5 * flame, .01), 0., 1.); float fl = .8 + .2 * noise(vec2(time * 23., k * 5.)); float e = pow(abs(dot(n, v)), 1.6);
          o = vec4(vec3(1.25) * pow(1. - k, 1.3) * (.25 + .75 * e) * fl * min(flame * 2.4, 1.), 0.); return; }
        float d = max(dot(n, light), 0.); float sky = .5 + .5 * n.z; float rim = pow(1. - abs(dot(n, v)), 3.); vec3 hv = normalize(light - v); float s = pow(max(dot(n, hv), 0.), 46.);
        vec3 c;
        if (inside > .5) { float edge = m.x < .5 ? 1. : .35; c = vec3(.018) + vec3(.1 * edge) * d + vec3(.05) * rim * edge + tint * .05 * sky * edge + s * .15 * edge; }
        else if (m.x > 1.5) c = m.y > .84 ? vec3(.97) : vec3(.012) + vec3(.3) * pow(m.y, 12.);
        else if (m.x > .5) c = vec3(.17) * (.2 + d + .3 * max(dot(n, -v), 0.)) + vec3(.16) * rim + s * .3;
        else { float band = smoothstep(.06, .02, abs(own.y + 1.35)) + smoothstep(.06, .02, abs(own.y - 4.55)); c = mix(vec3(.84), vec3(.1), clamp(band, 0., 1.)) * (.1 + .72 * d + .26 * max(dot(n, -v), 0.)) + tint * .12 * sky + vec3(.2) * rim + s * .5; }
        o = vec4(c, 1.); }`],
    // An album's ground is a record: grooves that catch the light, and the cover where the ship stands.
    ground: [`in vec3 p, n; uniform mat4 see; uniform vec3 cam; out vec3 w, nn, rel; void main() { w = p; nn = n; rel = p - cam; gl_Position = see * vec4(rel, 1.); }`,
    `in vec3 w, nn, rel; out vec4 o; uniform vec3 day, tint, spot; uniform vec4 way; uniform float has, played, high, burn, time, start, lane, pad; uniform sampler2D art; ${NOISE}
      void main() { float q = length(w.xy); vec2 out_ = w.xy / max(q, .001); vec3 v = normalize(rel); float far = length(rel); vec3 n = normalize(nn);
        float fw = fwidth(q); float rough = smoothstep(way.x, way.x + 30., q);
        float gr = sin(q * 22.) * smoothstep(.12, .03, fw) + sin(q * 5.1 + .7 * sin(q * .6)) * .6 * smoothstep(.5, .12, fw);
        n = normalize(n + vec3(out_ * gr * .16 * (1. - rough * .7), 0.));
        float d = max(dot(n, day), 0.); vec3 hv = normalize(day - v); vec3 t = vec3(-out_.y, out_.x, 0.); float an = pow(max(0., 1. - pow(dot(t, hv), 2.)), 60.) * (1. - rough * .8);
        float band = .75 + .25 * sin(q * .9) * sin(q * .37 + 2.); float grain = noise(w.xy * .7) * .5 + noise(w.xy * 3.1) * .25 * smoothstep(.3, .05, fw);
        vec3 c = (tint * .34 + .03) * (.16 + 1.1 * d * band) * (.8 + .4 * grain) + (tint * .5 + .16) * an * band * .55;
        c += (tint * .3) * rough * (d + .08) * (.5 + grain);
        // The way from song to song, lit as far as it's been played.
        if (way.w > 0. && q > start - 1.2) { float turns = (q - start) / lane - (atan(w.y, w.x) - way.y) / 6.2831853; float k = fract(turns + .5) - .5; float off = abs(k) * lane; float rr = q - k * lane;
          float along = (rr * rr - start * start) / (2. * lane / 6.2831853); float here = smoothstep(-.3, .3, along) * smoothstep(way.w + .3, way.w - .3, along);
          float lw = max(fw, .012); float line = smoothstep(.07 + lw, .07, off) * .8 + exp(-off * 3.2) * .16; float sung = step(along, played);
          c += here * line * mix(tint * .5 + .16, vec3(1.), sung) * mix(.55, 1., sung) * exp(-far * .012); }
        // Where the ship stands.
        if (q < pad + .6) { vec2 uv = vec2(dot(w.xy, vec2(sin(way.z), -cos(way.z))), dot(w.xy, vec2(cos(way.z), sin(way.z)))) / pad * .5 + .5; vec3 cv = mix(tint * .6 + .05, texture(art, uv).rgb, has);
          float in_ = smoothstep(pad + fw, pad - fw, q); c = mix(c, cv * (.16 + .84 * d), in_); c = mix(c, vec3(.62) * (.25 + .75 * d), smoothstep(.09 + fw, .09, abs(q - pad)));
          c = mix(c, vec3(.01), smoothstep(.62 + fw, .62 - fw, q)); c += vec3(.5) * smoothstep(.05 + fw, .05, abs(q - .68)); }
        vec2 sh = w.xy + day.xy / max(day.z, .2) * (high + 2.6); float shade = smoothstep(4.6 + high * .1, 1.1, length(sh)) * .7 / (1. + high * .05); c *= 1. - shade; c += vec3(.9) * burn * exp(-q * .28) / (1. + high * .2);
        c += vec3(.5) * spot.z * exp(-length(w.xy - spot.xy) * 1.1);
        vec3 air = tint * .2 + .006; c = mix(c, air, 1. - exp(-pow(far / 190., 1.7))); o = vec4(c, 1.); }`],
    stones: [`in vec3 p, n; in vec2 u; uniform mat4 see; uniform vec3 cam; out vec3 nn, rel; out vec2 uv; flat out float k; out float up;
      void main() { rel = p - cam; nn = n; k = u.x; uv = vec2(sign(u.y) * .5 + .5, abs(u.y) - 10.); up = p.z; gl_Position = see * vec4(rel, 1.); }`,
    `in vec3 nn, rel; in vec2 uv; flat in float k; in float up; out vec4 o; uniform vec3 day, tint; uniform float on, at, wide; uniform mediump sampler2DArray words;
      void main() { vec3 n = normalize(nn), v = normalize(rel); float d = max(dot(n, day), 0.); vec3 hv = normalize(day - v); float s = pow(max(dot(n, hv), 0.), 22.); float rim = pow(1. - abs(dot(n, v)), 4.);
        vec3 c = (tint * .14 + .03) * (.35 + d) + tint * .06 * max(n.z, 0.) + vec3(.1) * s + (tint * .3 + .08) * rim;
        if (k >= 0.) { vec2 q = vec2(uv.x, uv.y / wide); float here = abs(k - at) < .5 ? 1. : 0.; float sings = abs(k - on) < .5 ? 1. : 0.;
          if (q.y > 0. && q.y < 1.) { vec4 t = texture(words, vec3(q, k)); c = mix(c, vec3(t.r) * mix(.9, 1., max(here, sings)), t.a); }
          float edge = smoothstep(.05, .03, min(uv.x, 1. - uv.x) * wide); c += edge * (.1 + .5 * here + .8 * sings); }
        float far = length(rel); c = mix(c, tint * .2 + .006, 1. - exp(-pow(far / 190., 1.7))); o = vec4(c, 1.); }`],
    veil: [`in vec2 a; out vec2 q; void main() { q = a; gl_Position = vec4(a, 0., 1.); }`,
    `in vec2 q; out vec4 o; uniform vec3 tint; uniform float much; ${NOISE} void main() { vec3 c = tint * (.34 - .16 * length(q)) + .01 + (hash(gl_FragCoord.xy) - .5) / 255.; o = vec4(c * much, much); }`],
  };

  // ------------------------------------------------------------ covers, as pictures WebGL may use
  const refuses = new Set(); // hosts that don't let a page read their pictures: those are fetched by the app
  async function picture(url) {
    const load = (src, cross) => new Promise((resolve, reject) => { const img = new Image(); if (cross) img.crossOrigin = 'anonymous'; img.referrerPolicy = 'no-referrer'; img.onload = () => resolve(img); img.onerror = () => reject(new Error('No picture')); img.src = src; });
    if (/^(data|blob):/.test(url)) return load(url);
    let host = ''; try { host = new URL(url, location.href).host; } catch { /* not an address */ }
    if (/^https?:/.test(new URL(url, location.href).protocol) && !refuses.has(host)) { try { return await load(url, true); } catch { refuses.add(host); } }
    const res = await eclipse.share.image(url); if (!res || !res.ok) throw new Error('No picture'); return load(res.dataUrl);
  }
  const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255].map((v) => v / 255); };
  /** A cover's color as light: as bright as the others', so a dark cover still glows. */
  function glow(hex) { if (!hex) return GRAY; const c = rgb(hex); const hi = Math.max(...c, 0.01); return c.map((v) => v * (0.5 + 0.5 * hi) * (0.82 / hi)); }

  function create(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (!gl) return null;
    const programs = {};
    const compile = (type, text) => { const s = gl.createShader(type); gl.shaderSource(s, HEAD + text); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s)); return s; };
    for (const [name, [v, f]] of Object.entries(PROGRAMS)) {
      const p = gl.createProgram(); gl.attachShader(p, compile(gl.VERTEX_SHADER, v)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, f));
      ['p', 'n', 'u', 'a'].forEach((a, i) => gl.bindAttribLocation(p, i, a)); gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`${name}: ${gl.getProgramInfoLog(p)}`);
      const at = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS) || 0; i < n; i++) { const u = gl.getActiveUniform(p, i); at[u.name] = [gl.getUniformLocation(p, u.name), u.type]; }
      programs[name] = { p, at };
    }
    let at = null; // the program in use
    const use = (name, values) => { at = programs[name].at; gl.useProgram(programs[name].p); set(values); };
    function set(values) {
      for (const [k, v] of Object.entries(values)) {
        const u = at[k]; if (!u) continue;
        if (u[1] === gl.FLOAT) gl.uniform1f(u[0], v); else if (u[1] === gl.FLOAT_VEC3) gl.uniform3fv(u[0], v); else if (u[1] === gl.FLOAT_VEC2) gl.uniform2fv(u[0], v); else if (u[1] === gl.FLOAT_VEC4) gl.uniform4fv(u[0], v);
        else if (u[1] === gl.FLOAT_MAT4) gl.uniformMatrix4fv(u[0], false, v); else gl.uniform1i(u[0], v);
      }
    }

    /** A shape's corners on the graphics card. Drawn again and again until it's let go. */
    function mesh({ corners, order }, mode = gl.TRIANGLES) {
      const vao = gl.createVertexArray(); const vb = gl.createBuffer(); const ib = gl.createBuffer();
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, corners, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, order, gl.STATIC_DRAW);
      [[0, 3, 0], [1, 3, 12], [2, 2, 24]].forEach(([i, n, from]) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, n, gl.FLOAT, false, 32, from); }); gl.bindVertexArray(null);
      return { n: order.length, draw(from = 0, n = order.length) { if (!n) return; gl.bindVertexArray(vao); gl.drawElements(mode, n, gl.UNSIGNED_INT, from * 4); }, drop() { gl.deleteVertexArray(vao); gl.deleteBuffer(vb); gl.deleteBuffer(ib); } };
    }
    const square = gl.createVertexArray(); gl.bindVertexArray(square); gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW); gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null);
    const fillAll = () => { gl.bindVertexArray(square); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); };

    const sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    function texture(source, size) {
      const c = document.createElement('canvas'); c.width = size; c.height = size; const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
      const w = source.naturalWidth || source.width; const ht = source.naturalHeight || source.height; const s = Math.min(w, ht); g.drawImage(source, (w - s) / 2, (ht - s) / 2, s, s, 0, 0, size, size);
      const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); for (const e of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, e, gl.CLAMP_TO_EDGE);
      if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8); return t;
    }
    const blank = (() => { const c = document.createElement('canvas'); c.width = 2; c.height = 2; return texture(c, 2); })();

    // ---- Covers, the largest in sight first ----
    const arts = new Map(); // address -> { tex, size, tint, state: 'loading' | 'ready' | 'gone', img }
    let busy = 0; let closed = false;
    function want(url, size) {
      if (!url) return null; let art = arts.get(url);
      if (!art) { art = { tex: null, size: 0, tint: GRAY, state: '' }; arts.set(url, art); }
      if (art.state === '' && busy < AT_ONCE) {
        busy++; art.state = 'loading';
        picture(url).then((img) => { if (closed) return; art.img = img; art.size = 256; art.tex = texture(img, 256); try { art.tint = glow(mainColor(img)); } catch { /* keeps gray */ } art.state = 'ready'; }).catch(() => { art.state = 'gone'; }).finally(() => { busy--; });
      }
      if (art.state === 'ready' && size > art.size && art.img) { gl.deleteTexture(art.tex); art.size = size; art.tex = texture(art.img, size); if (size >= 1024) art.img = null; }
      return art;
    }

    let things = {}; let albums = []; let words = null; let scale = 1; let slow = 16;
    const first = (order, corners, kind) => { let i = 0; while (i < order.length && corners[order[i] * 8 + 6] !== kind) i++; return i; };
    function sized() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2) * scale; const w = Math.max(1, Math.round(canvas.clientWidth * dpr)); const t = Math.max(1, Math.round(canvas.clientHeight * dpr));
      if (canvas.width !== w || canvas.height !== t) { canvas.width = w; canvas.height = t; } return dpr;
    }

    const api = {
      get lost() { return gl.isContextLost(); },
      tint: (url) => { const a = url && arts.get(url); return a ? a.tint : GRAY; },
      /** What's the same for a whole flight, from `flight.shape`. */
      begin(shape) {
        const ship = shape('ship'); things.fire = first(ship.order, ship.corners, 3); things.ship = mesh(ship); things.cockpit = mesh(shape('cockpit'));
        things.stars = mesh(shape('stars'), gl.POINTS); things.dust = mesh(shape('dust'), gl.LINES);
      },
      /** The galaxy, and its albums' covers by number. */
      galaxy(shape, covers) { if (things.orbits) things.orbits.drop(); things.orbits = mesh(shape('orbits'), gl.LINES); albums = covers; },
      /** An album's ground. `signs` is a picture for each song's stone, square. */
      ashore(shape, signs, size) {
        for (const k of ['ground', 'stones']) if (things[k]) things[k].drop(); things.ground = mesh(shape('ground')); things.stones = mesh(shape('stones'));
        if (words) gl.deleteTexture(words); words = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, words);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(size)) + 1, gl.RGBA8, size, size, Math.max(1, signs.length));
        signs.forEach((c, i) => gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, c));
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); for (const e of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, e, gl.CLAMP_TO_EDGE);
        if (sharp) gl.texParameterf(gl.TEXTURE_2D_ARRAY, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      },
      /** One stone's picture again. */
      sign(i, c, size) { if (!words) return; gl.bindTexture(gl.TEXTURE_2D_ARRAY, words); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, size, size, 1, gl.RGBA, gl.UNSIGNED_BYTE, c); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); },
      /** A frame. `now` is the flight's state; `show` fills its sky and says how many. */
      draw(now, flight, { time, dt, show, lit, marked, played, singing, calm, songs }) {
        const dpr = sized();
        // A computer that can't keep up draws fewer pixels.
        slow += (Math.min(dt * 1000, 60) - slow) * 0.03; if (slow > 25 && scale > 0.5) { scale -= 0.125; slow = 16; }
        const see = flight.seen.now.slice(0, 16); const cabin = flight.seen.now.slice(16, 32); const aspect = canvas.width / canvas.height; const t = Math.tan(now.fov / 2);
        const many = show(canvas.height / dpr); const sky = flight.sky.now; const here = now.onGround; const landed = albums[now.landed] && want(albums[now.landed], 1024); const tint = landed ? landed.tint : GRAY; const ground = here ? 1 : 0;
        gl.viewport(0, 0, canvas.width, canvas.height); gl.depthMask(true); gl.clearDepth(1); gl.clear(gl.DEPTH_BUFFER_BIT | gl.COLOR_BUFFER_BIT); gl.depthFunc(gl.LEQUAL);
        gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE);
        use('sky', { right: now.right, up: now.up, ahead: now.ahead, wide: [t * aspect, t], tint, day: now.day, ground }); fillAll();
        gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); use('stars', { see, scale: Math.max(1, dpr) * 1.15, ground }); things.stars.draw();
        gl.enable(gl.DEPTH_TEST);

        // Covers: what's largest in the window is fetched first.
        const asked = []; for (let i = 0; i < many; i++) if (sky[i * ROW] === 0) asked.push(i); asked.sort((a, b) => sky[b * ROW + 15] - sky[a * ROW + 15]); for (const i of asked) want(albums[sky[i * ROW + 1]], sky[i * ROW + 15] > 190 ? 1024 : 256);
        const window_ = { right: now.right, up: now.up, ahead: now.ahead, wide: [t * aspect, t] };
        const body = (i) => {
          const r = sky.subarray(i * ROW, i * ROW + ROW); const [kind, index] = r; const art = kind === 0 ? arts.get(albums[index]) : null; const px = r[15] * dpr;
          if (kind === 0) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, (art && art.tex) || blank); }
          set({ kind, at: [r[2], r[3], r[4]], r: r[5], light: [r[6], r[7], r[8]], axis: [r[9], r[10], r[11]], side: [r[12], r[13], r[14]], px, rating: r[16], haze: r[17], seed: r[18], extra: r[19],
            tint: art ? art.tint : GRAY, has: art && art.tex ? 1 : 0, lod: art && art.size ? Math.max(0, Math.log2(art.size / Math.max(px * 1.6, 1))) : 0, marked: marked === (kind === 1 ? 100000 + index : index) && kind < 2 ? 1 : 0,
            pad: kind === 1 ? 5 : kind === 0 ? (r[16] >= 9 ? 2.2 : 1.5) : 4 });
          fillAll();
        };
        use('body', { ...window_, see, time: calm ? 0 : time, art: 0 }); for (let i = 0; i < many; i++) if (sky[i * ROW] !== 3) body(i);

        gl.depthMask(false);
        if (!here) { use('orbits', { see, cam: now.cam, lit }); things.orbits.draw(); if (!calm) { use('dust', { see, cam: now.cam, moved: now.moved, box: 420 }); things.dust.draw(); } }
        gl.depthMask(true);

        // The nearest genre is what lights the ship.
        let light = now.day; if (!here) { let best = 1e12; for (let i = 0; i < many; i++) if (sky[i * ROW] === 1) { const d = Math.hypot(sky[i * ROW + 2], sky[i * ROW + 3], sky[i * ROW + 4]); if (d < best) { best = d; light = [sky[i * ROW + 2] / d, sky[i * ROW + 3] / d, sky[i * ROW + 4] / d + 0.35]; } } const l = Math.hypot(...light) || 1; light = light.map((v) => v / l); }
        gl.enable(gl.CULL_FACE);
        if (here && things.ground) {
          gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.BLEND); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, (landed && landed.tex) || blank);
          let spot = [0, 0, 0]; for (let i = 0; i < many; i++) if (sky[i * ROW] === 3) spot = [sky[i * ROW + 2] + now.cam[0], sky[i * ROW + 3] + now.cam[1], 0.3];
          use('ground', { see, cam: now.cam, day: now.day, tint, art: 0, has: landed && landed.tex ? 1 : 0, way: [now.edge, now.from, now.from - 0.42, songs * now.gap], played, spot, high: now.high, burn: now.high > 0 ? now.thrust : 0, time, start: 15, lane: 11, pad: 9 }); things.ground.draw();
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, words); use('stones', { see, cam: now.cam, day: now.day, tint, words: 1, on: singing, at: marked >= 200000 && marked < 300000 ? marked - 200000 : now.stone, wide: 2.5 }); things.stones.draw(); gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.BLEND);
        }
        if (here || now.swap > 0.02) {
          const ship = { see, cam: now.cam, at: now.ship, r: now.turn.slice(0, 3), f: now.turn.slice(3, 6), t: now.turn.slice(6, 9), light, tint: here ? tint : GRAY, flame: now.thrust, squeeze: 1, inside: 0, time: calm ? 0 : time };
          use('solid', ship); gl.disable(gl.BLEND); things.ship.draw(0, things.fire); gl.enable(gl.BLEND);
          if (now.thrust > 0.02) { gl.depthMask(false); gl.disable(gl.CULL_FACE); things.ship.draw(things.fire, things.ship.n - things.fire); gl.enable(gl.CULL_FACE); gl.depthMask(true); }
        }
        if (here) { gl.disable(gl.CULL_FACE); use('body', { ...window_, see, time: 0, art: 0 }); for (let i = 0; i < many; i++) if (sky[i * ROW] === 3) body(i); gl.enable(gl.CULL_FACE); }
        if (!here && now.swap <= 0.02) {
          gl.clear(gl.DEPTH_BUFFER_BIT); gl.disable(gl.BLEND); const turn = [now.right, now.ahead, now.up].map((a) => a[0] * light[0] + a[1] * light[1] + a[2] * light[2]);
          use('solid', { see: cabin, cam: [0, 0, 0], at: [0, 0, 0], r: [1, 0, 0], f: [0, 1, 0], t: [0, 0, 1], light: turn, tint: GRAY, flame: 0, squeeze: Math.min(1.35, Math.max(0.42, aspect / 1.6)), inside: 1, time: 0 }); things.cockpit.draw(); gl.enable(gl.BLEND);
        }
        if (now.veil > 0.002) { gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); use('veil', { tint, much: now.veil }); fillAll(); }
      },
      close() { closed = true; for (const t of Object.values(things)) if (t && t.drop) t.drop(); for (const a of arts.values()) if (a.tex) gl.deleteTexture(a.tex); arts.clear(); things = {}; const lose = gl.getExtension('WEBGL_lose_context'); if (lose) lose.loseContext(); },
    };
    return api;
  }

  let able = null;
  /** Whether this computer can draw it at all. */
  function works() { if (able === null) { try { const c = document.createElement('canvas'); const gl = c.getContext('webgl2'); able = Boolean(gl) && typeof WebAssembly === 'object'; if (gl) { const l = gl.getExtension('WEBGL_lose_context'); if (l) l.loseContext(); } } catch { able = false; } } return able; }
  return { create, works };
})();
