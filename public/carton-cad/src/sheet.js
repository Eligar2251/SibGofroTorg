// Раскладка заготовок на листе. Поворот — только шагами по 90°.
import { CanvasView } from './canvasview.js';
import { uid, segDist, rnd, fmt, mapPts } from './geom.js';

// Матрица canvas [a,b,c,d,e,f] для заготовки с габаритом b, повёрнутой r раз по часовой
export function matrix(it, b) {
  const { x: X, y: Y, r } = it;
  if (r === 1) return [0, 1, -1, 0, b.h + b.y + X, Y - b.x];
  if (r === 2) return [-1, 0, 0, -1, b.w + b.x + X, b.h + b.y + Y];
  if (r === 3) return [0, -1, 1, 0, X - b.y, b.w + b.x + Y];
  return [1, 0, 0, 1, X - b.x, Y - b.y];
}
export const placed = (ents, it, b) => { const m = matrix(it, b); return ents.map(e => ({ ...e, p: mapPts(e.p, (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]) })); };

// Лучшая сетка из двух блоков разной ориентации (по габаритам)
export function pack(w, h, S) {
  const W = S.w - 2 * S.m + S.gap, H = S.h - 2 * S.m + S.gap, g = S.gap; let best = [];
  const block = (x, y, bw, bh, r, cw, ch) => { const o = []; for (let j = 0; (j + 1) * ch <= bh + 1e-6; j++) for (let i = 0; (i + 1) * cw <= bw + 1e-6; i++) o.push({ x: S.m + x + i * cw, y: S.m + y + j * ch, r }); return o; };
  for (const r of [0, 1]) {
    const cw = (r ? h : w) + g, ch = (r ? w : h) + g;
    for (let n = 0; n * cw <= W + 1e-6; n++) { const o = [...block(0, 0, n * cw, H, r, cw, ch), ...block(n * cw, 0, W - n * cw, H, 1 - r, ch, cw)]; if (o.length > best.length) best = o; }
    for (let n = 0; n * ch <= H + 1e-6; n++) { const o = [...block(0, 0, W, n * ch, r, cw, ch), ...block(0, n * ch, W, H - n * ch, 1 - r, ch, cw)]; if (o.length > best.length) best = o; }
  }
  return best;
}

export class Sheet {
  constructor(cv, api) { // api: state(), info(did) → {box, outline, path, inner, name}, commit(items), sel(), coord()
    this.api = api; this.sel = new Set(); this.snapOn = true; this.bad = new Map();
    this.v = new CanvasView(cv, { box: () => ({ x: 0, y: 0, w: api.state().sheet.w, h: api.state().sheet.h }), draw: c => this.draw(c), down: (w, e) => this.down(w, e), move: (w, e) => this.move(w, e), up: () => this.up(), cancel: () => { this.drag = this.tmp = null; this.check(); this.v.redraw(); } });
  }
  items() { return this.tmp || this.api.state().items; }
  dim(it) { const b = this.api.info(it.did).box; return it.r % 2 ? { w: b.h, h: b.w } : { w: b.w, h: b.h }; }
  segs(it) {
    const f = this.api.info(it.did), m = matrix(it, f.box), P = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
    return { s: f.outline.map(o => [...P(o[0], o[1]), ...P(o[2], o[3])]), inner: f.inner && P(...f.inner) };
  }
  check() {
    const I = this.items(), { sheet: S } = this.api.state(), bad = new Map(), cache = new Map();
    const G = it => { if (!cache.has(it)) cache.set(it, this.segs(it)); return cache.get(it); };
    I.forEach((a, i) => {
      const A = this.dim(a), e = 0.01;
      if (a.x < S.m - e || a.y < S.m - e || a.x + A.w > S.w - S.m + e || a.y + A.h > S.h - S.m + e) bad.set(a.id, a.x < -e || a.y < -e || a.x + A.w > S.w + e || a.y + A.h > S.h + e ? 'выходит за лист' : 'заходит на поле');
      for (let j = 0; j < i; j++) {
        const b = I[j], B = this.dim(b);
        if (a.x + A.w <= b.x + e || b.x + B.w <= a.x + e || a.y + A.h <= b.y + e || b.y + B.h <= a.y + e) continue;
        if (overlap(G(a), G(b))) { bad.set(a.id, 'пересекается'); bad.set(b.id, 'пересекается'); }
      }
    });
    this.bad = bad;
  }
  select(ids) { this.sel = new Set(ids); this.api.sel(); this.v.redraw(); }
  clean() { const ids = new Set(this.api.state().items.map(i => i.id)); for (const i of this.sel) if (!ids.has(i)) this.sel.delete(i); this.check(); this.v.redraw(); }
  pick([x, y]) {
    const L = [...this.items()].reverse().filter(it => { const d = this.dim(it); return x >= it.x && y >= it.y && x <= it.x + d.w && y <= it.y + d.h; });
    return L.find(it => inside(this.segs(it).s, x, y)) || L[0];
  }
  down(w, ev) {
    const h = this.pick(w);
    if (!h) { if (!ev.shiftKey) this.select([]); return; }
    if (ev.shiftKey) { const s = new Set(this.sel); s.has(h.id) ? s.delete(h.id) : s.add(h.id); this.select(s); if (!s.has(h.id)) return; }
    else if (!this.sel.has(h.id)) this.select([h.id]);
    this.drag = { w, h };
  }
  move(w, ev) {
    this.api.coord(`X ${fmt(w[0])}  Y ${fmt(w[1])}`);
    const d = this.drag; if (!d) return;
    if (!d.on && Math.hypot(w[0] - d.w[0], w[1] - d.w[1]) * this.v.s < 3) return;
    d.on = true;
    let dx = w[0] - d.w[0], dy = w[1] - d.w[1];
    const { sheet: S, items } = this.api.state();
    if (this.snapOn && !ev.altKey) {
      const D = this.dim(d.h), tol = 9 / this.v.s, xs = [S.m, S.w - S.m - D.w], ys = [S.m, S.h - S.m - D.h];
      for (const o of items) if (!this.sel.has(o.id)) { const q = this.dim(o); xs.push(o.x, o.x + q.w + S.gap, o.x - S.gap - D.w, o.x + q.w - D.w); ys.push(o.y, o.y + q.h + S.gap, o.y - S.gap - D.h, o.y + q.h - D.h); }
      const near = (v, l) => { const b = l.reduce((a, c) => Math.abs(c - v) < Math.abs(a - v) ? c : a); return Math.abs(b - v) < tol ? b : Math.round(v); };
      dx = near(d.h.x + dx, xs) - d.h.x; dy = near(d.h.y + dy, ys) - d.h.y;
    }
    this.tmp = items.map(i => this.sel.has(i.id) ? { ...i, x: rnd(i.x + dx), y: rnd(i.y + dy) } : i);
    this.check(); this.v.redraw();
  }
  up() { const t = this.tmp; this.drag = this.tmp = null; if (t) this.api.commit(t); this.v.redraw(); }
  apply(fn) { if (this.sel.size) this.api.commit(this.api.state().items.map(i => this.sel.has(i.id) ? fn(i) : i)); }
  nudge(dx, dy) { this.apply(i => ({ ...i, x: rnd(i.x + dx), y: rnd(i.y + dy) })); }
  turn(q) { // q = 1 по часовой, 3 против
    const L = this.items().filter(i => this.sel.has(i.id)); if (!L.length) return;
    const B = L.map(i => ({ ...this.dim(i), x: i.x, y: i.y })), x0 = Math.min(...B.map(b => b.x)), y0 = Math.min(...B.map(b => b.y));
    const cx = (x0 + Math.max(...B.map(b => b.x + b.w))) / 2, cy = (y0 + Math.max(...B.map(b => b.y + b.h))) / 2;
    this.apply(i => {
      const d = this.dim(i), ux = i.x + d.w / 2 - cx, uy = i.y + d.h / 2 - cy, nx = cx + (q === 1 ? -uy : uy), ny = cy + (q === 1 ? ux : -ux);
      return { ...i, r: (i.r + q) % 4, x: rnd(nx - d.h / 2), y: rnd(ny - d.w / 2) };
    });
  }
  remove() { if (this.sel.size) this.api.commit(this.api.state().items.filter(i => !this.sel.has(i.id))); }
  // Первое свободное по габаритам место; если его нет — рядом с листом
  place(did, r = 0) {
    const { sheet: S, items } = this.api.state(), O = items.map(i => ({ ...this.dim(i), x: i.x, y: i.y }));
    for (const rot of [r, (r + 1) % 4]) {
      const D = this.dim({ did, r: rot }), xs = [S.m, ...O.map(o => o.x + o.w + S.gap)].sort((a, b) => a - b), ys = [S.m, ...O.map(o => o.y + o.h + S.gap)].sort((a, b) => a - b);
      for (const y of ys) for (const x of xs) {
        if (x + D.w > S.w - S.m + 0.01 || y + D.h > S.h - S.m + 0.01) continue;
        if (!O.some(o => x < o.x + o.w + S.gap - 0.01 && o.x < x + D.w + S.gap - 0.01 && y < o.y + o.h + S.gap - 0.01 && o.y < y + D.h + S.gap - 0.01)) return { id: uid(), did, r: rot, x: rnd(x), y: rnd(y) };
      }
    }
    return { id: uid(), did, r, x: rnd(Math.max(S.w, ...O.map(o => o.x + o.w)) + 30), y: 0, out: true };
  }
  draw(c) {
    const v = this.v, { sheet: S } = this.api.state(), s = v.s;
    c.save(); c.translate(v.ox, v.oy); c.scale(s, s);
    c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = 14; c.fillStyle = '#e9e1cd'; c.fillRect(0, 0, S.w, S.h); c.shadowBlur = 0; c.shadowColor = 'transparent';
    c.lineWidth = 1.5 / s; c.strokeStyle = '#8a7f68'; c.strokeRect(0, 0, S.w, S.h);
    if (S.m) { c.lineWidth = 1 / s; c.setLineDash([5 / s, 4 / s]); c.strokeStyle = '#b3a687'; c.strokeRect(S.m, S.m, S.w - 2 * S.m, S.h - 2 * S.m); c.setLineDash([]); }
    for (const it of this.items()) {
      const f = this.api.info(it.did), bad = this.bad.has(it.id), on = this.sel.has(it.id), d = this.dim(it);
      c.save(); c.transform(...matrix(it, f.box));
      c.fillStyle = bad ? 'rgba(220,51,56,.22)' : on ? 'rgba(255,170,50,.3)' : 'rgba(214,170,110,.28)'; c.fill(f.path.fill, 'evenodd');
      c.lineWidth = 1.3 / s; c.strokeStyle = '#2f6fd0'; c.setLineDash([6 / s, 4 / s]); c.stroke(f.path.crease); c.setLineDash([]); c.strokeStyle = '#d92b31'; c.stroke(f.path.cut); c.restore();
      if (on) { c.strokeStyle = '#ff9200'; c.lineWidth = 2 / s; c.strokeRect(it.x, it.y, d.w, d.h); }
    }
    c.restore();
    for (const it of this.items()) { const d = this.dim(it), q = v.px(it.x + d.w / 2, it.y + d.h / 2), b = this.bad.get(it.id); if (d.w * s > 90) v.label(q[0], q[1], b ? b : `${this.api.info(it.did).name} · ${it.r * 90}°`, b ? '#c0262b' : '#263445'); }
    const a = v.px(S.w / 2, S.h), b = v.px(S.w, S.h / 2); v.label(a[0], a[1] + 16, fmt(S.w) + ' мм');
    c.save(); c.translate(b[0] + 16, b[1]); c.rotate(Math.PI / 2); v.label(0, 0, fmt(S.h) + ' мм'); c.restore();
  }
}

function inside(S, x, y) { let c = false; for (const [a, b, d, e] of S) if ((b > y) !== (e > y) && x < (d - a) * (y - b) / (e - b) + a) c = !c; return c; }
function deep(S, x, y) { return inside(S, x, y) && S.every(q => segDist(x, y, ...q).d > 0.05); }
function overlap(A, B) {
  const side = (a, b, c, d, x, y) => ((c - a) * (y - b) - (d - b) * (x - a)) / (Math.hypot(c - a, d - b) || 1), E = 0.01;
  for (const p of A.s) for (const q of B.s) {
    if (Math.max(p[0], p[2]) < Math.min(q[0], q[2]) || Math.max(q[0], q[2]) < Math.min(p[0], p[2]) || Math.max(p[1], p[3]) < Math.min(q[1], q[3]) || Math.max(q[1], q[3]) < Math.min(p[1], p[3])) continue;
    const a = side(...p, q[0], q[1]), b = side(...p, q[2], q[3]), c = side(...q, p[0], p[1]), d = side(...q, p[2], p[3]);
    if (((a > E && b < -E) || (a < -E && b > E)) && ((c > E && d < -E) || (c < -E && d > E))) return true;
  }
  const mid = (X, Y) => X.s.some(q => deep(Y.s, (q[0] + q[2]) / 2, (q[1] + q[3]) / 2)) || (X.inner && deep(Y.s, ...X.inner));
  return mid(A, B) || mid(B, A);
}
