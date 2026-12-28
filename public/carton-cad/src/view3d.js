// Просмотр 3D на чистом WebGL (без библиотек)
import { app, tris, pose, bounds } from './fold.js';
import { clamp } from './geom.js';

const DEF_IN = [0.93, 0.79, 0.58], DEF_OUT = [0.80, 0.61, 0.38], DEF_EDGE = [0.60, 0.43, 0.25];
const VS = 'attribute vec3 p;attribute vec3 n;attribute vec3 c;uniform mat4 m;varying vec3 vn;varying vec3 vc;varying vec3 vp;void main(){vn=n;vc=c;vp=p;gl_Position=m*vec4(p,1.);}';
const FS = 'precision mediump float;varying vec3 vn;varying vec3 vc;varying vec3 vp;uniform vec3 eye;uniform float lit;void main(){if(lit<.5){gl_FragColor=vec4(vc,1.);return;}vec3 N=normalize(vn);if(dot(N,eye-vp)<0.)N=-N;float l=.62+.32*max(dot(N,normalize(vec3(.35,-.5,.85))),0.)+.14*max(dot(N,normalize(vec3(.8,.4,.1))),0.);gl_FragColor=vec4(vc*l,1.);}';

export class View3D {
  constructor(cv, onError) {
    this.cv = cv; this.yaw = -0.75; this.pitch = 0.6; this.dist = 1500; this.pan = [0, 0, 0]; this.center = [0, 0, 0];
    const gl = this.gl = cv.getContext('webgl', { antialias: true });
    if (!gl) { onError('Браузер не поддерживает WebGL — 3D недоступно.'); return; }
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
    const pr = this.pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) { onError('Не удалось запустить 3D: ' + gl.getProgramInfoLog(pr)); this.gl = null; return; }
    gl.useProgram(pr);
    this.loc = { p: gl.getAttribLocation(pr, 'p'), n: gl.getAttribLocation(pr, 'n'), c: gl.getAttribLocation(pr, 'c'), m: gl.getUniformLocation(pr, 'm'), eye: gl.getUniformLocation(pr, 'eye'), lit: gl.getUniformLocation(pr, 'lit') };
    this.bt = gl.createBuffer(); this.bl = gl.createBuffer(); this.nt = this.nl = 0;
    new ResizeObserver(() => {
      const r = cv.getBoundingClientRect(); if (!r.width) return;
      const k = Math.min(2, devicePixelRatio || 1); cv.width = r.width * k; cv.height = r.height * k; this.redraw();
    }).observe(cv);
    this.input();
  }
  input() {
    const P = new Map(), cv = this.cv;
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('pointerdown', e => { cv.setPointerCapture(e.pointerId); P.set(e.pointerId, [e.clientX, e.clientY]); });
    const end = e => P.delete(e.pointerId);
    cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
    cv.addEventListener('pointermove', e => {
      const o = P.get(e.pointerId); if (!o) return;
      const dx = e.clientX - o[0], dy = e.clientY - o[1];
      if (P.size === 2) {
        const q = [...P.entries()].find(([k]) => k !== e.pointerId)[1];
        const a = Math.hypot(o[0] - q[0], o[1] - q[1]), b = Math.hypot(e.clientX - q[0], e.clientY - q[1]);
        this.zoom(a / Math.max(1, b)); this.shift(dx / 2, dy / 2);
      } else if (e.buttons & 6 || e.shiftKey) this.shift(dx, dy);
      else { this.yaw -= dx * 0.008; this.pitch = clamp(this.pitch + dy * 0.008, -1.5, 1.5); }
      P.set(e.pointerId, [e.clientX, e.clientY]); this.redraw();
    });
    cv.addEventListener('wheel', e => { e.preventDefault(); this.zoom(Math.exp(e.deltaY * 0.001)); this.redraw(); }, { passive: false });
  }
  zoom(k) { this.dist = clamp(this.dist * k, 30, 60000); }
  shift(dx, dy) {
    const { r, u } = this.axes(), k = this.dist * 0.75 / Math.max(1, this.cv.clientHeight);
    for (let i = 0; i < 3; i++) this.pan[i] += (-dx * r[i] + dy * u[i]) * k;
  }
  axes() {
    const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
    return { back: [cp * cy, cp * sy, sp], r: [-sy, cy, 0], u: [-sp * cy, -sp * sy, cp] };
  }
  fit(b) {
    this.pan = [0, 0, 0];
    this.dist = Math.max(100, Math.hypot(...b.hi.map((v, i) => v - b.lo[i])) * 1.55);
    this.redraw();
  }
  show(an, o) { // o: {T, open, d, lines, inCol, outCol, edgeCol}
    const IN = o.inCol || DEF_IN, OUT = o.outCol || DEF_OUT, EDGE = o.edgeCol || DEF_EDGE;
    pose(an, o);
    const b = bounds(an, o.d); this.center = b.lo.map((v, i) => (v + b.hi[i]) / 2);
    if (!this.gl) return b;
    const V = [], Ln = [], d = o.d;
    const tri = (a, p, q, c) => {
      const ux = p[0] - a[0], uy = p[1] - a[1], uz = p[2] - a[2], vx = q[0] - a[0], vy = q[1] - a[1], vz = q[2] - a[2];
      const n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx], l = Math.hypot(...n) || 1;
      for (const w of [a, p, q]) V.push(w[0], w[1], w[2], n[0] / l, n[1] / l, n[2] / l, c[0], c[1], c[2]);
    };
    const quad = (a, p, q, w, c) => { tri(a, p, q, c); tri(a, q, w, c); };
    const line = (a, p, c) => Ln.push(...a, 0, 0, 1, ...c, ...p, 0, 0, 1, ...c);
    const CUT = [0.36, 0.25, 0.14], FOLD = o.lines ? [0.14, 0.46, 0.82] : [0.62, 0.47, 0.30], cutc = o.lines ? [0.86, 0.2, 0.2] : CUT;
    for (const part of an.parts) for (const f of part.order) {
      const m = f.M;
      for (const [a, p, q] of tris(f)) {
        tri(app(m, a[0], a[1], 0), app(m, p[0], p[1], 0), app(m, q[0], q[1], 0), IN);
        tri(app(m, a[0], a[1], -d), app(m, q[0], q[1], -d), app(m, p[0], p[1], -d), OUT);
      }
      for (const r of f.rings) r.pts.forEach((a, i) => {
        const p = r.pts[(i + 1) % r.pts.length], A = app(m, a[0], a[1], 0), B = app(m, p[0], p[1], 0), C = app(m, p[0], p[1], -d), D = app(m, a[0], a[1], -d);
        if (!r.cre[i]) { quad(A, B, C, D, EDGE); line(D, C, cutc); }
        line(A, B, r.cre[i] ? FOLD : cutc);
      });
      for (const [a, p] of f.cuts) for (const z of [0.1, -d - 0.1]) line(app(m, a[0], a[1], z), app(m, p[0], p[1], z), cutc);
      // Скругление картона по сгибу
      if (f.parent && f.th > 0.03 && !f.shift) {
        const u = f.hinge.u, M = f.parent.M;
        const dir = t => [-d * u[1] * Math.sin(t), d * u[0] * Math.sin(t), -d * Math.cos(t)];
        for (const [a, p] of f.hinge.es) for (let i = 0; i < 6; i++) {
          const g = dir(f.th * i / 6), h = dir(f.th * (i + 1) / 6);
          const A = app(M, a[0] + g[0], a[1] + g[1], g[2]), B = app(M, p[0] + g[0], p[1] + g[1], g[2]);
          const C = app(M, p[0] + h[0], p[1] + h[1], h[2]), D = app(M, a[0] + h[0], a[1] + h[1], h[2]);
          quad(A, B, C, D, OUT);
          tri(app(M, a[0], a[1], 0), A, D, EDGE); tri(app(M, p[0], p[1], 0), B, C, EDGE);
        }
      }
    }
    const R = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], 200), G = R > 3000 ? 500 : R > 700 ? 100 : 50, z = b.lo[2] - 1;
    const gx = Math.round(this.center[0] / G) * G, gy = Math.round(this.center[1] / G) * G, n = Math.ceil(R / G), gc = [0.17, 0.19, 0.23];
    for (let i = -n; i <= n; i++) { line([gx + i * G, gy - n * G, z], [gx + i * G, gy + n * G, z], gc); line([gx - n * G, gy + i * G, z], [gx + n * G, gy + i * G, z], gc); }
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bt); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(V), gl.DYNAMIC_DRAW); this.nt = V.length / 9;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.bl); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(Ln), gl.DYNAMIC_DRAW); this.nl = Ln.length / 9;
    this.redraw();
    return b;
  }
  redraw() { if (!this.raf && this.gl) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); }
  draw() {
    const gl = this.gl, W = this.cv.width, H = this.cv.height; if (!W || !H) return;
    const { back, r, u } = this.axes(), f = back.map(v => -v), t = this.center.map((v, i) => v + this.pan[i]);
    const eye = t.map((v, i) => v + back[i] * this.dist), dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const k = Math.tan(0.36), asp = W / H, sc = Math.min(1, asp), ky = k / sc, kx = ky * asp, nr = this.dist / 40, fr = this.dist * 12;
    const a = (fr + nr) / (fr - nr), bb = -2 * fr * nr / (fr - nr), zf = -dot(f, eye);
    const rows = [[...r.map(v => v / kx), -dot(r, eye) / kx], [...u.map(v => v / ky), -dot(u, eye) / ky], [...f.map(v => v * a), zf * a + bb], [...f, zf]];
    const m = new Float32Array(16);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) m[j * 4 + i] = rows[i][j];
    gl.viewport(0, 0, W, H); gl.clearColor(0.059, 0.067, 0.082, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST); gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2);
    gl.uniformMatrix4fv(this.loc.m, false, m); gl.uniform3fv(this.loc.eye, eye);
    const pass = (buf, n, mode, lit) => {
      if (!n) return;
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      [this.loc.p, this.loc.n, this.loc.c].forEach((l, i) => { if (l < 0) return; gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 3, gl.FLOAT, false, 36, i * 12); });
      gl.uniform1f(this.loc.lit, lit); gl.drawArrays(mode, 0, n);
    };
    pass(this.bt, this.nt, gl.TRIANGLES, 1); pass(this.bl, this.nl, gl.LINES, 0);
  }
}
