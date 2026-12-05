/* Wrapped: the haze, behind the story's slides and on the Library banner.
   Soft blobs of brightness, warped by slow noise, then mapped through the night
   palette (night, indigo, ember, magenta, violet, moonlight) with film grain on top.
   A blob is [centerX, centerY, radiusX, radiusY, brightness] in story-column units. */
(() => {
  'use strict';
  const SLOTS = 10;

  const VERT = `#version 300 es
  in vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }`;
  const FRAG = `#version 300 es
  precision highp float;
  uniform vec2 u_res; uniform vec3 u_col; uniform float u_time; uniform float u_grain; uniform vec2 u_off; uniform float u_soft;
  uniform vec4 u_b[${SLOTS}]; uniform float u_v[${SLOTS}];
  out vec4 o;
  const vec3 PAL[11] = vec3[11](
    vec3(.027,.024,.05), vec3(.035,.027,.08), vec3(.063,.043,.16), vec3(.18,.07,.24), vec3(.59,.18,.29),
    vec3(1.,.51,.27), vec3(.94,.27,.63), vec3(.49,.31,1.), vec3(.59,.71,1.), vec3(.88,.90,1.), vec3(.96,.95,1.));
  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  vec2 grad(vec2 i) { float a = hash(i) * 6.2831853; return vec2(cos(a), sin(a)); }
  float gn(vec2 p) {
    vec2 i = floor(p), f = fract(p); vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    float a = dot(grad(i), f), b = dot(grad(i + vec2(1, 0)), f - vec2(1, 0));
    float c = dot(grad(i + vec2(0, 1)), f - vec2(0, 1)), d = dot(grad(i + vec2(1, 1)), f - vec2(1, 1));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
  float fbm(vec2 p) { return gn(p) * 0.67 + gn(mat2(0.8, -0.6, 0.6, 0.8) * p * 2.03 + 7.1) * 0.33; }
  void main() {
    vec2 p = vec2(gl_FragCoord.x - u_col.x, (u_res.y - gl_FragCoord.y) - u_col.y) / u_col.z;
    vec2 f = p * vec2(0.0036, 0.0054) + u_off;
    vec2 w = vec2(fbm(f + vec2(u_time * 0.021, 0.0)), fbm(f + vec2(31.7, 12.3 - u_time * 0.017)));
    vec2 q = p + w * 165.0;
    float v = 0.0;
    for (int i = 0; i < ${SLOTS}; i++) {
      vec2 d = (q - u_b[i].xy) / u_b[i].zw;
      float e = (length(d) - 1.0) * min(u_b[i].z, u_b[i].w);
      v = max(v, u_v[i] * (1.0 - smoothstep(-u_soft, u_soft, e)));
    }
    float x = clamp(v, 0.0, 1.0) * 10.0;
    int k = min(int(floor(x)), 9);
    vec3 c = mix(PAL[k], PAL[k + 1], x - float(k));
    float n = fract(sin(dot(gl_FragCoord.xy + u_grain * 37.0, vec2(12.9898, 78.233))) * 43758.5453);
    c += (n - 0.5) * (0.05 + 0.1 * dot(c, vec3(0.333)));
    o = vec4(c, 1.0);
  }`;

  function create(canvas) {
    const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
    if (!gl) { console.error('WebGL2 is not available; the haze is not drawn.'); return { ok: false, slots: SLOTS, resize() {}, draw() {} }; }
    const shader = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s)); return s; };
    const prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) console.error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, 'a');
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const U = Object.fromEntries(['u_res', 'u_col', 'u_time', 'u_grain', 'u_off', 'u_soft', 'u_b', 'u_v'].map((n) => [n, gl.getUniformLocation(prog, n)]));
    const bArr = new Float32Array(SLOTS * 4); const vArr = new Float32Array(SLOTS);
    let dpr = 1;

    return {
      ok: true, slots: SLOTS,
      resize(width, height) {
        dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr);
        gl.viewport(0, 0, canvas.width, canvas.height);
      },
      /** column: { x, y, scale } in CSS pixels. blobs: up to SLOTS arrays. */
      draw({ column, blobs, off, soft, time, grain }) {
        for (let i = 0; i < SLOTS; i++) {
          const b = blobs[i];
          bArr.set(b ? [b[0], b[1], Math.max(1, b[2]), Math.max(1, b[3])] : [0, 0, 1, 1], i * 4);
          vArr[i] = b ? b[4] : 0;
        }
        gl.uniform2f(U.u_res, canvas.width, canvas.height);
        gl.uniform3f(U.u_col, column.x * dpr, column.y * dpr, column.scale * dpr);
        gl.uniform1f(U.u_time, time);
        gl.uniform1f(U.u_grain, grain);
        gl.uniform2f(U.u_off, off[0], off[1]);
        gl.uniform1f(U.u_soft, soft);
        gl.uniform4fv(U.u_b, bArr);
        gl.uniform1fv(U.u_v, vArr);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
  }

  window.Haze = { create, SLOTS };
})();
