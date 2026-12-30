'use strict';

/* global Orbits */
/* exported Space */

// The space: a camera, and the bent sheet it looks at. Everything with gravity
// (genres, and a record seen up close) dips the sheet, drawn as lit contour
// lines (Tanaka's method: bright where the slope faces the light, dark where it
// turns away) and drifting dust, by the graphics card. What lies on it (records,
// names) is drawn by whoever is using it, with project() saying where on the
// screen a point in space is. Records are pressed here too, so every section
// draws the same ones.
const Space = (() => {
  const { TAU, clamp } = Orbits;
  const SLOTS = 24; const WAVES = 5; const SPEED = 9;
  const TILT = 0.88; const ABOVE = 1.5; // how high the camera sits: at an angle, or looking down

  // ---- Camera --------------------------------------------------------------
  const size = { w: 0, h: 0, dpr: 1 };
  /**
   * x, y: the spot looked at. dist: how far from it. az, el: from which side
   * and how high. f: the lens; a long one keeps far records readable, a short
   * one gives a horizon. sx, sy: how far off the middle of the screen that spot
   * is. bend: how deep the space looks, 0 flat. ink: how bright its lines are.
   * near: how bright they are close to the camera, where words may sit.
   */
  const cam = { x: 0, y: 0, dist: 100, az: 0, el: TILT, f: 1.9, sx: 0, sy: 0, bend: 1, ink: 1, near: 1 };
  let bodies = []; // everything with gravity: { m, D, s, b, R, dim, lit, cur: { x, y, D, s, b, R } }
  let eye = null; let R; let U; let F;
  const lens = () => size.h * cam.f;

  /** Point the camera where `cam` says. Call after changing it, before asking where anything is. */
  function aim() {
    const { x, y, dist, az, el } = cam; const ce = Math.cos(el);
    const o = [Math.sin(az) * ce, -Math.cos(az) * ce, Math.sin(el)];
    eye = [x + o[0] * dist, y + o[1] * dist, o[2] * dist];
    F = [-o[0], -o[1], -o[2]];
    R = [Math.cos(az), Math.sin(az), 0];
    U = [R[1] * F[2], -R[0] * F[2], R[0] * F[1] - R[1] * F[0]];
  }
  /** A point in space as [x, y, how far away, pixels per unit there]. */
  function project(x, y, z) {
    const a = x - eye[0]; const b = y - eye[1]; const c = z - eye[2];
    const depth = Math.max(0.5, a * F[0] + b * F[1] + c * F[2]); const k = lens() / depth;
    return [size.w / 2 + cam.sx + (a * R[0] + b * R[1]) * k, size.h / 2 + cam.sy - (a * U[0] + b * U[1] + c * U[2]) * k, depth, k];
  }
  /** Where a point on the screen lands on the undisturbed plane (or on a flat one at height z). */
  function ground(sx, sy, z = 0) {
    const a = (sx - size.w / 2 - cam.sx) / lens(); const b = -(sy - size.h / 2 - cam.sy) / lens();
    const d = [0, 1, 2].map((i) => F[i] + R[i] * a + U[i] * b);
    const t = d[2] < -0.02 ? (z - eye[2]) / d[2] : cam.dist * 8; // above the horizon there is no plane: somewhere far off
    return [eye[0] + d[0] * t, eye[1] + d[1] * t];
  }

  // Ripples: waves that travel out over the sheet, from a record landing on a new orbit.
  let waves = [];
  const wave = (x, y, amp) => { waves.push({ x, y, amp, t: 0 }); if (waves.length > WAVES) waves.shift(); };
  /** Let time pass for them. Says whether any are left. */
  const passWaves = (dt) => { waves = waves.filter((v) => { v.t += dt; return v.t < 6; }); return waves.length > 0; };
  /** How deep space is at a point (the shader's sheet() is the same thing). */
  function heightAt(x, y) {
    let z = 0;
    for (const w of bodies) { const c = w.cur; if (!c.D) continue; const k = 1 + ((x - c.x) ** 2 + (y - c.y) ** 2) / (c.s * c.s); z -= (c.D * cam.bend) / Math.sqrt(k * Math.sqrt(k)); }
    for (const v of waves) { const d = Math.hypot(x - v.x, y - v.y); const p = d - v.t * SPEED; if (p > -7 && p < 7) z += (v.amp * Math.exp(-v.t * 0.55 - p * p * 0.11) * Math.cos(p * 1.25)) / (1 + d * 0.03); }
    return z;
  }
  /**
   * How a flat thing at this spot looks on screen: [a, b, c, d, x, y], a canvas
   * transform in which one world unit is one drawing unit. (ax, ay): which way
   * is right. `lay`: how much it follows the slope it lies on.
   */
  function lay(x, y, z, ax, ay, amount) {
    const e = 0.25; const bx = -ay; const by = ax; const here = amount ? heightAt(x, y) : 0;
    const [px, py] = project(x, y, z);
    const p = project(x + ax * e, y + ay * e, z + (amount && (heightAt(x + ax * e, y + ay * e) - here) * amount));
    const q = project(x + bx * e, y + by * e, z + (amount && (heightAt(x + bx * e, y + by * e) - here) * amount));
    return [(p[0] - px) / e, (p[1] - py) / e, -(q[0] - px) / e, -(q[1] - py) / e, px, py];
  }
  /** Set a canvas to draw something lying there. */
  function layOn(ctx, ...where) { const d = size.dpr; const m = lay(...where); ctx.setTransform(d * m[0], d * m[1], d * m[2], d * m[3], d * m[4], d * m[5]); }

  // ---- The sheet and the dust (WebGL) ---------------------------------------
  let canvas = null; let gl = null; let sheet; let mesh; let meshCount = 0; let dust = { count: 0 }; let handed = null;
  /** Draw on this canvas from now on. False when there is no graphics card to do it. */
  function start(el) {
    if (canvas) return Boolean(gl);
    canvas = el; build();
    // The graphics card can be taken away (a phone does it to pages in the background) and given back.
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); gl = null; });
    canvas.addEventListener('webglcontextrestored', () => { build(); if (handed) scatter(...handed); canvas.dispatchEvent(new CustomEvent('back')); });
    return Boolean(gl);
  }
  function build() {
    gl = canvas.getContext('webgl2', { antialias: false, alpha: false }); meshCount = 0; dust = { count: 0 };
    if (!gl) return;
    // Shared by the sheet and the dust: how deep space is at a point.
    const SPACE = `uniform vec4 W[${SLOTS}]; uniform int N; uniform vec4 V[${WAVES}]; uniform int NV; uniform vec3 eye, R, U, F; uniform vec4 lens;
    float fall(float k){ float r = inversesqrt(k); return r*sqrt(r); }
    float ripple(int i, float d){ float p = d - V[i].w*${SPEED}.; return V[i].z*exp(-V[i].w*.55 - p*p*.11)*cos(p*1.25)/(1.+d*.03); }
    float sheet(vec2 q){ float z = 0.; for (int i=0;i<N;i++){ vec2 d=(q-W[i].xy)/W[i].w; z -= W[i].z*fall(1.+dot(d,d)); } for (int i=0;i<NV;i++) z += ripple(i, distance(q,V[i].xy)); return z; }`;
    const HEAD = '#version 300 es\n    precision highp float; precision highp int;';
    // The mesh is laid over the screen and dropped onto the plane, so it's as fine beside you as on the horizon.
    // It starts well past the top of the screen: a deep well up there pulls it down.
    const VS = `${HEAD} in vec2 p; uniform float far; out vec2 q; out float c;
    ${SPACE}
    void main(){ vec2 n = (p*2.-1.)*vec2(1.12,1.6) + vec2(0.,.18); vec3 d = F + R*((n.x-lens.z)/lens.x) + U*((n.y+lens.w)/lens.y);
      float t = d.z < -.02 ? min(-eye.z/d.z, far) : far; q = eye.xy + d.xy*t;
      vec3 v = vec3(q, sheet(q))-eye; c = dot(v,F);
      gl_Position = vec4(dot(v,R)*lens.x + c*lens.z, dot(v,U)*lens.y - c*lens.w, c*1.002-2., c); }`;
    const FS = `${HEAD} in vec2 q; in float c; out vec4 o; uniform float dim[${SLOTS}]; uniform float gap, dpr, level, ink; uniform vec2 light, fog, front;
    ${SPACE}
    float lines(float f, float w){ float g = fwidth(f); float d = abs(fract(f-.5)-.5)/g; return (1.-smoothstep(w-.6,w+.6,d)) * (1.-smoothstep(.28,.6,g)) + smoothstep(.28,.6,g)*.35; }
    void main(){ float z=0., lit=0., tot=0.; vec2 g=vec2(0.);
      for (int i=0;i<N;i++){ vec2 d=q-W[i].xy; float s=W[i].w; float k=1.+dot(d,d)/(s*s); float a=W[i].z*fall(k); z-=a; g+=d*a*1.5/(k*s*s); float p=a*a*a; lit+=p*dim[i]; tot+=p; }
      for (int i=0;i<NV;i++){ vec2 d=q-V[i].xy; float l=length(d)+1e-4; z+=ripple(i,l); g+=(d/l)*(ripple(i,l+.1)-ripple(i,l-.1))*5.; }
      lit = tot>0. ? lit/tot : 1.;
      float slope = length(g); vec2 dir = slope>1e-5 ? g/slope : vec2(0.);
      float face = dot(dir, -light);              // 1: this slope looks at the light, -1: away from it
      float depth = clamp(-z/9., 0., 1.);
      float lv = -z/gap; float lod = floor(level);
      float wide = mix(.38, 1.0, pow(abs(face),1.4)) * dpr;
      float line = mix(lines(lv*exp2(lod), wide), lines(lv*exp2(lod+1.), wide), smoothstep(.2,.9,level-lod));
      float tone = mix(.16, .92, smoothstep(-.35, 1., face)) * mix(.4, 1., smoothstep(.04,.5,slope));
      // Fades out toward the horizon, and beside you when words sit there.
      float away = exp(-pow(max(0.,c-fog.x)/fog.y, 2.)) * mix(front.x, 1., smoothstep(front.y, front.y*1.6, c));
      vec3 base = mix(vec3(.051), vec3(0.), smoothstep(.25,1.,depth)*ink);
      base += .055*smoothstep(0.,1.,face)*smoothstep(.05,.5,slope)*ink*away;
      o = vec4(mix(base, vec3(1.), line*tone*mix(.3,1.,lit)*ink*away), 1.); }`;
    // Dust. Every speck's whole path is worked out here from the clock, so thousands cost next to nothing. Most spiral
    // into a genre, faster the closer they get (as orbits do). The rest stream between genres that share albums.
    const DUST_VS = `${HEAD} in vec4 a; in vec2 e; uniform vec4 B[${SLOTS}]; uniform float T, dpr, heads, ink; uniform vec2 light; out float shown;
    ${SPACE}
    void main(){ int i = int(a.x); float rnd = a.w; float tail = e.y; vec2 q; float shine;
      if (e.x < 0.) {
        float b = B[i].x, ro = mix(b*1.7, B[i].y*1.45, rnd), lo = pow(ro,1.5), li = pow(b*.96,1.5);
        float L = 7. + ro*1.1; float t = fract(T/L + a.z); t = max(0., t - tail*.42/L);
        float k = mix(lo, li, t); float r = pow(k, .6667); float th = a.y + 5.2*L/(lo-li)*(log(lo)-log(k));
        vec2 n = vec2(cos(th), sin(th)); q = W[i].xy + n*r;
        float near = b/r; float beam = .62 + .55*dot(vec2(-n.y,n.x), light);   // brighter on the side turning toward the light
        shine = smoothstep(0.,.14,t) * mix(.1, .75, near*near) * beam * B[i].w;
      } else {
        int j = int(e.x); vec2 d = W[j].xy - W[i].xy; float l = length(d); d /= l; vec2 s = vec2(-d.y,d.x);
        float t = fract(T/(4.5+l*.16) + a.z); t = clamp(t - tail*.012, 0., 1.);
        float x = mix(B[i].y*.8, l - B[j].y*.45, t*t*(3.-2.*t)); float bow = sin(3.1416*t);
        q = W[i].xy + d*x + s*(bow*(l*.19 + (rnd-.5)*3.) + (rnd-.5)*1.4 + .35*sin(t*9.+a.y));
        shine = bow*(.25+.5*fract(rnd*5.1))*min(B[i].w, B[j].w)*max(B[i].z, B[j].z);
      }
      shown = shine * (1.-tail) * ink;
      vec3 v = vec3(q, sheet(q) + .1 + a.y*.045)-eye; float c = dot(v,F);
      gl_Position = vec4(dot(v,R)*lens.x + c*lens.z, dot(v,U)*lens.y - c*lens.w, c*1.002-2., c);
      gl_PointSize = (1.6 + 1.9*fract(rnd*7.3)) * dpr; if (heads > .5 && (tail > .5 || fract(rnd*13.7) > .34)) gl_Position = vec4(9.,9.,9.,1.); }`;
    const DUST_FS = `#version 300 es
    precision highp float; in float shown; out vec4 o; uniform mediump float glow;
    void main(){ float k = 1.; if (glow > .5) { float d = length(gl_PointCoord-.5)*2.; k = 1.-smoothstep(.25,1.,d); } o = vec4(vec3(shown*k), 1.); }`;
    const program = (vs, fs, uniforms) => {
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { if (!gl.isContextLost()) console.error(`space: ${gl.getProgramInfoLog(p)}`); return null; }
      return { p, u: Object.fromEntries(['W', 'N', 'V', 'NV', 'eye', 'R', 'U', 'F', 'lens', 'dpr', 'light', 'ink', ...uniforms].map((n) => [n, gl.getUniformLocation(p, n)])) };
    };
    sheet = program(VS, FS, ['dim', 'far', 'gap', 'level', 'fog', 'front']); const specks = program(DUST_VS, DUST_FS, ['B', 'T', 'heads', 'glow']);
    if (!sheet || !specks) { gl = null; return; }
    dust = { count: 0, ...specks };

    const NX = 240; const NY = 222; const verts = new Float32Array(NX * NY * 2); const idx = new Uint32Array((NX - 1) * (NY - 1) * 6);
    for (let j = 0, i = 0; j < NY; j++) for (let x = 0; x < NX; x++) { verts[i++] = x / (NX - 1); verts[i++] = j / (NY - 1); }
    for (let j = 0; j < NY - 1; j++) for (let x = 0; x < NX - 1; x++) { const n = j * NX + x; idx.set([n, n + 1, n + NX, n + 1, n + NX + 1, n + NX], meshCount); meshCount += 6; }
    mesh = gl.createVertexArray(); gl.bindVertexArray(mesh);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(sheet.p, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    dust.vao = gl.createVertexArray(); dust.buf = gl.createBuffer(); gl.bindVertexArray(dust.vao); gl.bindBuffer(gl.ARRAY_BUFFER, dust.buf);
    for (const [name, n, from] of [['a', 4, 0], ['e', 2, 16]]) { const l = gl.getAttribLocation(dust.p, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 24, from); }
    gl.bindVertexArray(null); gl.blendFunc(gl.ONE, gl.ONE); gl.enable(gl.DEPTH_TEST); gl.clearColor(0.051, 0.051, 0.051, 1);
  }

  /** Hand out the dust: more to what weighs more, and between genres by how many albums they share. `links` count in `bodies`. */
  function scatter(list, links) {
    handed = [list, links]; if (!gl || !list.length) return;
    const rows = []; const rnd = Math.random; const total = list.reduce((s, w) => s + w.m * w.R, 0) || 1;
    list.forEach((w, i) => { for (let n = Math.round((2300 * w.m * w.R) / total); n > 0; n--) rows.push([i, rnd() * TAU, rnd(), rnd() ** 1.35, -1]); });
    const most = Math.max(0.01, ...links.map((l) => l.s));
    for (const l of links) for (let n = Math.round((260 * l.s) / most); n > 0; n--) rows.push([l.from, rnd() * TAU, rnd(), rnd(), l.to]);
    for (let i = rows.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [rows[i], rows[j]] = [rows[j], rows[i]]; } // shuffled, so drawing only the first part thins it evenly
    const data = new Float32Array(rows.length * 12);
    rows.forEach((p, i) => data.set([...p, 0, ...p, 1], i * 12));
    gl.bindBuffer(gl.ARRAY_BUFFER, dust.buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); dust.count = rows.length;
  }
  function shared(u) {
    gl.uniform4fv(u.W, new Float32Array(bodies.flatMap((w) => [w.cur.x, w.cur.y, w.cur.D * cam.bend, w.cur.s]))); gl.uniform1i(u.N, bodies.length);
    if (waves.length) gl.uniform4fv(u.V, new Float32Array(waves.flatMap((v) => [v.x, v.y, v.amp, v.t])));
    gl.uniform1i(u.NV, waves.length);
    gl.uniform3fv(u.eye, eye); gl.uniform3fv(u.R, R); gl.uniform3fv(u.U, U); gl.uniform3fv(u.F, F);
    gl.uniform4f(u.lens, (lens() * 2) / size.w, (lens() * 2) / size.h, (cam.sx * 2) / size.w, (cam.sy * 2) / size.h);
    const la = cam.az + 2.36; gl.uniform2f(u.light, Math.cos(la), Math.sin(la)); // the light stays at the upper left of the screen
    gl.uniform1f(u.dpr, canvas.width / size.w);
  }
  /**
   * Draw the sheet and its dust. `clock` moves the dust. `whole`: how far back
   * the camera sits when all of it fits, which sets how close the lines are.
   * `share` of the dust is drawn, `shine` bright.
   */
  function draw({ clock, whole, share = 1, shine = 1 }) {
    if (!gl) return;
    gl.viewport(0, 0, canvas.width, canvas.height); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (!bodies.length || cam.ink < 0.01) return;
    gl.useProgram(sheet.p); gl.bindVertexArray(mesh); shared(sheet.u);
    gl.uniform1f(sheet.u.ink, cam.ink); gl.uniform1f(sheet.u.far, cam.dist * 7);
    gl.uniform2f(sheet.u.fog, cam.dist * 2.2, cam.dist * 1.8); gl.uniform2f(sheet.u.front, cam.near, cam.dist * 1.12);
    gl.uniform1fv(sheet.u.dim, new Float32Array(bodies.map((w) => 1 - Math.max(w.dim || 0, w.quiet || 0))));
    gl.uniform1f(sheet.u.gap, 0.5); gl.uniform1f(sheet.u.level, clamp(Math.log2(whole / cam.dist) * 0.9, 0, 3));
    gl.drawElements(gl.TRIANGLES, meshCount, gl.UNSIGNED_INT, 0);
    if (dust.count && share > 0 && shine > 0.02) {
      gl.useProgram(dust.p); shared(dust.u); gl.uniform1f(dust.u.ink, shine * cam.ink); gl.uniform1f(dust.u.T, clock);
      gl.uniform4fv(dust.u.B, new Float32Array(bodies.flatMap((w) => [Math.max(0.05, w.cur.b), w.cur.R, w.lit || 0, clamp(w.cur.D / (w.D || 1), 0, 1) * (1 - (w.dim || 0) * 0.8)])));
      gl.enable(gl.BLEND); gl.depthMask(false); gl.bindVertexArray(dust.vao);
      const n = Math.round(dust.count * share) * 2;
      gl.uniform1f(dust.u.heads, 0); gl.uniform1f(dust.u.glow, 0); gl.drawArrays(gl.LINES, 0, n);
      gl.uniform1f(dust.u.heads, 1); gl.uniform1f(dust.u.glow, 1); gl.drawArrays(gl.POINTS, 0, n);
      gl.disable(gl.BLEND); gl.depthMask(true);
    }
    gl.bindVertexArray(null);
  }

  /** Draw something else for a moment (a share card), then put the camera, the size and what's in the space back as they were. */
  function aside(px, side, fn) {
    const was = { cam: { ...cam }, size: { ...size }, bodies, waves, handed, w: canvas.width, h: canvas.height };
    try {
      Object.assign(size, { w: side, h: side, dpr: px / side }); canvas.width = px; canvas.height = px; waves = [];
      return fn();
    } finally {
      Object.assign(cam, was.cam); Object.assign(size, was.size); ({ bodies, waves } = was);
      canvas.width = was.w; canvas.height = was.h; if (was.handed) scatter(...was.handed); if (size.h) aim();
    }
  }

  // ---- Records --------------------------------------------------------------
  const NAME_FONT = '"Eclipse Display", "Jost", "Segoe UI", sans-serif';
  // Covers load a few at a time, the ones seen closest first, then your favorites, and only once their record is big enough on screen to show one.
  const queue = []; let loading = 0;
  function load(s, tries = 0) { queue.push({ s, tries }); setTimeout(pump); }
  function pump() {
    queue.sort((p, q) => p.tries - q.tries || q.s.first - p.s.first);
    while (loading < 6 && queue.length) {
      const { s, tries } = queue.shift(); const img = new Image(); let over = false;
      const end = (ok) => {
        if (over) return;
        over = true; clearTimeout(timer); loading--;
        if (ok) { s.img = img; s.small = false; s.big = null; s.sleeve = null; s.ready(); } else if (tries < 2) load(s, tries + 1);
        pump();
      };
      const timer = setTimeout(() => { end(false); img.src = ''; }, 25000);
      loading++; img.referrerPolicy = 'no-referrer'; img.fetchPriority = s.first > 10 ? 'high' : 'low'; img.onload = () => end(true); img.onerror = () => end(false); img.src = s.url;
    }
  }
  /** Draw a record with its cover as the label, S pixels wide. */
  function press(g, x, y, S, a, img) {
    g.save(); g.clearRect(x, y, S, S); g.translate(x, y); g.scale(S / 256, S / 256); g.imageSmoothingQuality = 'high';
    g.fillStyle = '#000'; g.beginPath(); g.arc(128, 128, 127, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.17)'; g.lineWidth = 1.6;
    for (const r of [108, 114, 120]) { g.beginPath(); g.arc(128, 128, r, 0, TAU); g.stroke(); }
    g.save(); g.beginPath(); g.arc(128, 128, 102, 0, TAU); g.clip();
    g.fillStyle = '#1b1b1b'; g.fillRect(0, 0, 256, 256);
    if (img) { const k = Math.max(204 / img.naturalWidth, 204 / img.naturalHeight); const w = img.naturalWidth * k; const hgt = img.naturalHeight * k; g.drawImage(img, 128 - w / 2, 128 - hgt / 2, w, hgt); } else {
      g.fillStyle = '#7d7d7d'; g.font = `110px ${NAME_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText((a.title || '?').trim().charAt(0).toUpperCase(), 128, 134);
    }
    g.restore();
    g.fillStyle = '#0d0d0d'; g.beginPath(); g.arc(128, 128, 6, 0, TAU); g.fill();
    g.strokeStyle = 'rgba(255,255,255,.42)'; g.lineWidth = 5; g.beginPath(); g.arc(128, 128, 123.5, 0, TAU); g.stroke();
    g.restore();
  }
  const CELL = 72; const ACROSS = 15; const STEP = CELL + 4;
  /**
   * A set of pressed records. Small ones share a few big pictures, so the
   * graphics card can draw hundreds in one go; ones seen close up get their
   * own. `ready` is called when a cover arrives. `images` (cover address ->
   * picture) is used as it is, instead of loading any.
   */
  function pressing(ready, images = null) {
    const pressed = new Map(); const pages = []; let used = 0;
    function newCell() {
      const at = used++ % (ACROSS * ACROSS);
      if (!at) { const c = document.createElement('canvas'); c.width = ACROSS * STEP; c.height = ACROSS * STEP; pages.push(c.getContext('2d')); }
      return { g: pages[pages.length - 1], x: (at % ACROSS) * STEP, y: Math.floor(at / ACROSS) * STEP };
    }
    /** What's kept for one album: its cover, and the pictures made of it. */
    function printOf(a) {
      let s = pressed.get(a.id);
      if (!s || s.url !== a.image) { s = { url: a.image, img: (images && images.get(a.image)) || null, small: false, cell: s ? s.cell : null, big: null, sleeve: null, asked: !a.image || Boolean(images), ready }; pressed.set(a.id, s); }
      if (!s.asked) { s.asked = true; s.first = a.rating; load(s); }
      return s;
    }
    /** Only the last few hundred big pictures of each kind are kept. */
    const recent = { big: new Set(), sleeve: new Set() };
    function keep(kind, s) { const set = recent[kind]; set.delete(s); set.add(s); if (set.size > 320) { const [oldest] = set; set.delete(oldest); oldest[kind] = null; } }
    const canvasOf = (px) => { const c = document.createElement('canvas'); c.width = px; c.height = px; return c; };
    const pressSmall = (s, a) => { if (!s.cell) s.cell = newCell(); press(s.cell.g, s.cell.x, s.cell.y, CELL, a, s.img); s.small = true; s.shown = true; s.owed = false; s.wait = false; };
    return {
      /**
       * Press the small ones about to be drawn ([album, half its width]) before
       * any is: the graphics card copies a page again when it's drawn after a
       * change. There's `most` milliseconds for it in a frame. The rest wait
       * their turn, with the letter up if it's only their cover that's new, and
       * as a star if they've never been seen (`waits`). Answers whether some do.
       */
      ahead(list, most) {
        const t = performance.now(); let left = false;
        for (const [a, px] of list) {
          if (px > 45) continue; const s = printOf(a); if (s.small) continue;
          if (performance.now() - t < most) { pressSmall(s, a); s.wait = false; } else { left = true; if (s.shown) { s.small = true; s.owed = true; } else s.wait = true; }
        }
        return left;
      },
      waits: (a) => { const s = pressed.get(a.id); return Boolean(s && s.wait); },
      /** Draw an album's record from -1 to 1 where `ctx` is set to; `px` is how wide half of it is on screen. `fine`: for the one being looked at up close. */
      draw(ctx, a, px, fine = false) {
        const s = printOf(a); if (fine) s.first = 99;
        if (px <= 45) {
          if (!s.small) pressSmall(s, a);
          ctx.drawImage(s.cell.g.canvas, s.cell.x, s.cell.y, CELL, CELL, -1, -1, 2, 2);
          if (s.owed) { s.owed = false; s.small = false; } // its cover is pressed another frame
          return;
        }
        const sharp = fine && px > 128 ? 512 : 256;
        if (!s.big || s.big.width < sharp) { s.big = canvasOf(sharp); press(s.big.getContext('2d'), 0, 0, sharp, a, s.img); }
        keep('big', s);
        ctx.drawImage(s.big, -1, -1, 2, 2);
      },
      /** Draw it on its way from a record (`sq` 0) to its square sleeve (`sq` 1), as it is in a list. */
      drawSleeve(ctx, a, sq) {
        const s = printOf(a); if (sq > 0.5 && !s.img) s.first = Math.max(s.first || 0, 20);
        if (!s.sleeve) {
          s.sleeve = canvasOf(192); const g = s.sleeve.getContext('2d'); g.fillStyle = '#1b1b1b'; g.fillRect(0, 0, 192, 192); g.imageSmoothingQuality = 'high';
          if (s.img) { const k = 192 / Math.min(s.img.naturalWidth, s.img.naturalHeight); const w = s.img.naturalWidth * k; const h = s.img.naturalHeight * k; g.drawImage(s.img, 96 - w / 2, 96 - h / 2, w, h); } else {
            g.fillStyle = '#7d7d7d'; g.font = `44px ${NAME_FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText((a.title || '?').trim().charAt(0).toUpperCase(), 96, 100);
          }
        }
        keep('sleeve', s);
        const round = 1 - sq * 0.985; const cell = 0.8 + 0.2 * sq; // the cover grows from the record's label out to its edge
        ctx.fillStyle = '#000'; ctx.beginPath(); ctx.roundRect(-1, -1, 2, 2, round); ctx.fill();
        ctx.save(); ctx.beginPath(); ctx.roundRect(-cell, -cell, cell * 2, cell * 2, round * cell); ctx.clip(); ctx.drawImage(s.sleeve, -cell, -cell, cell * 2, cell * 2); ctx.restore();
      },
      /** Draw the ones without a cover again: their letters use the app's own fonts, which have just loaded. */
      reletter() { for (const s of pressed.values()) if (!s.img) { s.small = false; s.big = null; s.sleeve = null; } },
    };
  }
  /** A record from far away: a point of light, brighter the higher you rated it. */
  const star = (() => {
    const c = document.createElement('canvas'); c.width = 32; c.height = 32; const g = c.getContext('2d');
    const f = g.createRadialGradient(16, 16, 0, 16, 16, 16); f.addColorStop(0, '#fff'); f.addColorStop(0.3, 'rgba(255,255,255,.85)'); f.addColorStop(0.62, 'rgba(255,255,255,.16)'); f.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = f; g.fillRect(0, 0, 32, 32); return c;
  })();

  return {
    TILT, ABOVE, size, cam, aim, project, ground, heightAt, lay, layOn, wave, passWaves, start, scatter, draw, aside, pressing, star,
    /** Whether the graphics card is drawing the sheet. Without one, whoever uses it draws plain rings instead. */
    get drawn() { return Boolean(gl); },
    get aimed() { return Boolean(eye); },
    get rippling() { return waves.length > 0; },
    calm() { waves = []; },
    get bodies() { return bodies; }, set bodies(list) { bodies = list; },
  };
})();
