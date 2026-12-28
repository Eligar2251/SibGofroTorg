// CAD-редактор заготовки
import { CanvasView } from './canvasview.js';
import { uid, flat, bez, bbox, solidBox, mapPts, segInt, entDist, subEnt, corner, arcCurves, arc3, rnd, fmt } from './geom.js';

export const COL = { cut: '#ff5459', crease: '#5aa2ff', guide: '#7d8aa0' };
export const HINTS = {
  select: 'Клик — выбрать, рамка — несколько, Shift — добавить. Тяни линию или её вершину (Alt — оторвать вершину от соседей).',
  line: 'Клик — точка, Shift — под 45°/90°, Esc или правый клик — закончить. Точный ввод: 100 · 100<45 · 50;20',
  rect: 'Два противоположных угла. Точный ввод: ширина;высота',
  circle: 'Центр, затем радиус. Точный ввод: радиус',
  arc: 'Начало, конец, затем точка на дуге',
  fillet: 'Кликни угол, где сходятся две линии. Радиус задаётся в панели',
  trim: 'Кликни кусок линии между пересечениями — он удалится',
  split: 'Кликни место, где разделить линию',
  measure: 'Две точки — расстояние',
  base: 'Кликни панель, которая останется на столе как дно в 3D'
};

export class Draft {
  constructor(cv, api) {
    this.api = api; this.tool = 'select'; this.type = 'cut'; this.sel = new Set(); this.pts = []; this.grid = 1; this.snapOn = true; this.radius = 10;
    this.v = new CanvasView(cv, {
      box: () => bbox(this.ents()), draw: c => this.draw(c), down: (w, e) => this.down(w, e), move: (w, e) => this.move(w, e),
      up: (w, e) => this.up(w, e), cancel: () => { this.drag = this.tmp = null; this.v.redraw(); }, alt: () => this.esc()
    });
  }
  ents() { return this.tmp || this.api.ents(); }
  setTool(t) { this.tool = t; this.pts = []; this.meas = null; this.drag = this.tmp = null; this.v.cv.style.cursor = t === 'select' ? 'default' : 'crosshair'; this.v.redraw(); }
  esc() {
    if (this.drag) { this.drag = this.tmp = null; } else if (this.pts.length || this.meas) { this.pts = []; this.meas = null; }
    else if (this.tool !== 'select') { this.setTool('select'); this.api.tool(); } else this.select([]);
    this.v.redraw();
  }
  select(ids) { this.sel = new Set(ids); this.api.sel(); this.v.redraw(); }
  chosen() { return this.api.ents().filter(e => this.sel.has(e.id)); }
  clean() { const ids = new Set(this.api.ents().map(e => e.id)); for (const i of this.sel) if (!ids.has(i)) this.sel.delete(i); this.v.redraw(); }

  snap(w, { skip, from, ev } = {}) {
    const [x, y] = w, tol = 10 / this.v.s; let best = null;
    if (this.snapOn) {
      const near = [];
      for (const e of this.api.ents()) if (!skip?.has(e.id) && e.k !== 'm') { const r = entDist(e, x, y); if (r.d < tol) near.push([e, r]); }
      const add = (p, kind, pen) => { const d = Math.hypot(p[0] - x, p[1] - y); if (d < tol && (!best || d + pen * tol < best.q)) best = { p, kind, q: d + pen * tol }; };
      for (const [e] of near) {
        const p = e.p; add([p[0], p[1]], 'конец', 0); add(p.slice(-2), 'конец', 0);
        add(e.k === 'c' ? bez(p, 0.5) : [(p[0] + p[2]) / 2, (p[1] + p[3]) / 2], 'середина', 0.3);
      }
      for (let i = 0; i < Math.min(8, near.length); i++) for (let j = i + 1; j < Math.min(8, near.length); j++) for (const h of hits(near[i][0], near[j][0])) add(h.p, 'пересечение', 0.1);
      if (this.pts[0]) add(this.pts[0], 'точка', 0);
      if (!best) {
        const n = near.filter(q => q[1].d < tol * 0.6).sort((a, b) => a[1].d - b[1].d)[0];
        if (n) { const p = subEnt(n[0], 0, n[1].t || 1e-9).slice(-2); best = { p, kind: 'на линии' }; }
        else best = { p: [Math.round(x / this.grid) * this.grid, Math.round(y / this.grid) * this.grid], kind: '' };
      }
    } else best = { p: [x, y], kind: '' };
    let p = best.p;
    if (from && ev?.shiftKey) {
      const dx = p[0] - from[0], dy = p[1] - from[1], a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * Math.PI / 4, l = dx * Math.cos(a) + dy * Math.sin(a);
      p = [from[0] + l * Math.cos(a), from[1] + l * Math.sin(a)];
    }
    return { p: p.map(v => rnd(v, 4)), kind: best.kind };
  }
  pick(w, tol) {
    let best = null;
    for (const e of this.api.ents()) { const r = entDist(e, w[0], w[1]); if (r.d < tol / this.v.s && (!best || r.d < best.d)) best = { e, ...r }; }
    return best;
  }
  verts(e) { const o = []; for (let i = 0; i < e.p.length; i += 2) o.push([e.p[i], e.p[i + 1], i / 2]); return o; }

  down(w, ev) {
    const tol = ev.pointerType === 'touch' ? 16 : 7, t = this.tool;
    if (t === 'select') {
      if (this.sel.size && this.sel.size <= 12) for (const e of this.chosen()) for (const [x, y, i] of this.verts(e)) {
        if (e.k !== 'm' && Math.hypot(x - w[0], y - w[1]) * this.v.s < tol + 1) { this.drag = { m: 'v', id: e.id, i, from: [x, y], w, ctl: e.k === 'c' && (i === 1 || i === 2) }; return; }
      }
      const h = this.pick(w, tol);
      if (!h) { this.drag = { m: 'box', w, to: w, add: ev.shiftKey }; return; }
      if (ev.shiftKey) { const s = new Set(this.sel); s.has(h.e.id) ? s.delete(h.e.id) : s.add(h.e.id); this.select(s); if (!s.has(h.e.id)) return; }
      else if (!this.sel.has(h.e.id)) this.select([h.e.id]);
      let g = w, d = 12 / this.v.s; // захват за ближайшую вершину выбранного
      for (const e of this.chosen()) for (const [x, y] of this.verts(e)) { const q = Math.hypot(x - w[0], y - w[1]); if (q < d) { d = q; g = [x, y]; } }
      this.drag = { m: 'move', w, g }; return;
    }
    if (['line', 'rect', 'circle', 'arc', 'measure'].includes(t)) { this.point(this.snap(w, { from: this.pts.at(-1), ev }).p); return; }
    if (t === 'base') {
      const all = this.api.ents(), old = all.find(e => e.k === 'm' && e.role !== 'lid');
      this.api.commit([...all.filter(e => e !== old), { id: uid(), k: 'm', t: 'guide', role: 'base', p: [...w] }]); return;
    }
    if (t === 'fillet') { this.fillet(w, tol + 5); return; }
    const h = this.pick(w, tol + 2);
    if (!h || h.e.k === 'm') { this.api.say('Здесь нет линии'); return; }
    const cuts = [0];
    if (t === 'trim') {
      for (const o of this.api.ents()) if (o !== h.e && o.k !== 'm') for (const q of hits(h.e, o)) cuts.push(q.t);
      cuts.push(1); cuts.sort((a, b) => a - b);
      let a = 0, b = 1; for (const c of cuts) { if (c <= h.t) a = c; if (c > h.t) { b = c; break; } }
      this.replace(h.e, [[0, a], [b, 1]]);
    } else this.replace(h.e, [[0, h.t], [h.t, 1]]);
  }
  replace(e, spans) {
    const parts = spans.filter(([a, b]) => b - a > 1e-4).map(([a, b]) => ({ ...e, id: uid(), p: subEnt(e, a, b) }));
    this.api.commit(this.api.ents().flatMap(x => x === e ? parts : [x]));
  }
  add(list) { this.api.commit([...this.api.ents(), ...list.map(([k, p]) => ({ id: uid(), k, t: this.type, p: p.map(v => rnd(v, 4)) }))]); }
  point(p) {
    const a = this.pts, t = this.tool, l = a.at(-1);
    if (l && Math.hypot(p[0] - l[0], p[1] - l[1]) < 0.01) return;
    if (t === 'line') {
      if (!l) this.pts = [p];
      else { const closed = a.length > 1 && Math.hypot(p[0] - a[0][0], p[1] - a[0][1]) < 0.05; this.add([['l', [...l, ...p]]]); this.pts = closed ? [] : [...a, p]; }
    } else if (t === 'rect') {
      if (!l) this.pts = [p];
      else if (Math.abs(p[0] - l[0]) > 0.01 && Math.abs(p[1] - l[1]) > 0.01) {
        const [x, y] = l, [X, Y] = p; this.pts = [];
        this.add([['l', [x, y, X, y]], ['l', [X, y, X, Y]], ['l', [X, Y, x, Y]], ['l', [x, Y, x, y]]]);
      }
    } else if (t === 'circle') {
      if (!l) this.pts = [p]; else { this.pts = []; this.add(arcCurves(l[0], l[1], Math.hypot(p[0] - l[0], p[1] - l[1]), 0, Math.PI * 2).map(c => ['c', c])); }
    } else if (t === 'arc') {
      if (a.length < 2) this.pts = [...a, p];
      else { const r = arc3(a[0], a[1], p); this.pts = []; this.add(r ? r.map(c => ['c', c]) : [['l', [...a[0], ...a[1]]]]); }
    } else if (!l) { this.pts = [p]; this.meas = null; } else { this.meas = [l, p]; this.pts = []; }
    this.v.redraw();
  }
  exact(text) { // 100 | 100<45 | 50;20
    const n = text.trim().replace(/,/g, '.'), l = this.pts.at(-1);
    if (!l) { const q = n.split(/[;\s]+/).map(Number); if (q.length === 2 && q.every(Number.isFinite)) { this.point(q); return true; } this.api.say('Сначала поставь точку или введи её координаты: X;Y'); return false; }
    let p = null;
    if (n.includes('<')) { const [r, a] = n.split('<').map(Number); p = [l[0] + r * Math.cos(a * Math.PI / 180), l[1] - r * Math.sin(a * Math.PI / 180)]; }
    else {
      const q = n.split(/[;\s]+/).map(Number);
      if (q.length === 2) p = [l[0] + q[0], l[1] + q[1]];
      else { const c = this.cur?.p || [l[0] + 1, l[1]], d = Math.hypot(c[0] - l[0], c[1] - l[1]); p = d ? [l[0] + (c[0] - l[0]) / d * q[0], l[1] + (c[1] - l[1]) / d * q[0]] : [l[0] + q[0], l[1]]; }
    }
    if (!n || !p.every(Number.isFinite)) { this.api.say('Формат: 100 · 100<45 · 50;20'); return false; }
    this.point(p.map(v => rnd(v, 4))); return true;
  }
  fillet(w, tol) {
    const all = this.api.ents(); let v = null, bd = tol * 1.5 / this.v.s;
    for (const e of all) if (e.k === 'l') for (const [x, y] of this.verts(e)) { const d = Math.hypot(x - w[0], y - w[1]); if (d < bd) { bd = d; v = [x, y]; } }
    const L = v ? all.filter(e => e.k === 'l' && this.verts(e).some(([x, y]) => Math.hypot(x - v[0], y - v[1]) < 0.1)) : [];
    if (L.length !== 2) { this.api.say(v ? 'Скругление работает, где сходятся ровно две прямые' : 'Рядом нет угла'); return; }
    const side = e => Math.hypot(e.p[0] - v[0], e.p[1] - v[1]) < 0.1 ? 0 : 2, far = e => side(e) ? [e.p[0], e.p[1]] : [e.p[2], e.p[3]];
    const A = far(L[0]), B = far(L[1]), q = corner(A[0], A[1], v[0], v[1], B[0], B[1], this.radius);
    if (!q) { this.api.say('Эти линии нельзя скруглить'); return; }
    const fix = (e, x, y) => { const p = [...e.p], i = side(e); p[i] = x; p[i + 1] = y; return { ...e, p }; };
    this.api.commit([...all.map(e => e === L[0] ? fix(e, q[0], q[1]) : e === L[1] ? fix(e, q[6], q[7]) : e), { id: uid(), k: 'c', t: L[0].t, p: q }]);
  }

  move(w, ev) {
    const d = this.drag;
    if (d) {
      if (!d.on && Math.hypot(w[0] - d.w[0], w[1] - d.w[1]) * this.v.s < 3) return;
      d.on = true;
      if (d.m === 'box') d.to = w;
      else if (d.m === 'move') {
        const c = this.snap([d.g[0] + w[0] - d.w[0], d.g[1] + w[1] - d.w[1]], { skip: this.sel, from: d.g, ev }), dx = c.p[0] - d.g[0], dy = c.p[1] - d.g[1];
        this.cur = c; d.delta = [dx, dy];
        this.tmp = this.api.ents().map(e => this.sel.has(e.id) ? { ...e, p: mapPts(e.p, (x, y) => [x + dx, y + dy]) } : e);
      } else {
        const same = (x, y) => Math.hypot(x - d.from[0], y - d.from[1]) < 0.05, all = this.api.ents();
        const hit = new Set(all.filter(e => e.k !== 'm' && (e.id === d.id || (!d.ctl && !ev.altKey && (same(e.p[0], e.p[1]) || same(...e.p.slice(-2)))))).map(e => e.id));
        const c = this.snap(w, { skip: hit, from: d.from, ev }), dx = c.p[0] - d.from[0], dy = c.p[1] - d.from[1]; this.cur = c;
        this.tmp = all.map(e => {
          if (!hit.has(e.id)) return e;
          const p = [...e.p], n = p.length, sh = i => { p[i] += dx; p[i + 1] += dy; };
          if (d.ctl) sh(d.i * 2);
          else { const s = same(e.p[0], e.p[1]), f = same(e.p[n - 2], e.p[n - 1]); if (s) { sh(0); if (n === 8) sh(2); } if (f) { sh(n - 2); if (n === 8) sh(4); } }
          return { ...e, p };
        });
      }
    } else this.cur = this.tool === 'select' ? null : this.snap(w, { from: this.pts.at(-1), ev });
    const q = this.cur?.p || w; this.api.coord(`X ${fmt(q[0])}  Y ${fmt(q[1])}` + (this.cur?.kind ? ' · ' + this.cur.kind : ''));
    this.v.redraw();
  }
  up() {
    const d = this.drag, t = this.tmp; this.drag = this.tmp = null; if (!d) return;
    if (d.m === 'box') {
      const x0 = Math.min(d.w[0], d.to[0]), x1 = Math.max(d.w[0], d.to[0]), y0 = Math.min(d.w[1], d.to[1]), y1 = Math.max(d.w[1], d.to[1]), full = d.to[0] >= d.w[0];
      const R = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], ins = q => q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1;
      const ids = !d.on ? [] : this.api.ents().filter(e => { const f = flat(e); return full ? f.every(ins) : f.some(ins) || f.some((q, i) => i && R.some((r, j) => segInt(f[i - 1], q, r, R[(j + 1) % 4]))); }).map(e => e.id);
      this.select(d.add ? [...this.sel, ...ids] : ids);
    } else if (t) this.api.commit(t.map(e => ({ ...e, p: e.p.map(v => rnd(v, 4)) })));
    this.cur = null; this.v.redraw();
  }

  apply(fn) { if (this.sel.size) this.api.commit(this.api.ents().map(e => this.sel.has(e.id) ? fn(e) : e)); }
  nudge(dx, dy) { this.apply(e => ({ ...e, p: mapPts(e.p, (x, y) => [rnd(x + dx, 4), rnd(y + dy, 4)]) })); }
  turn(kind) {
    const b = bbox(this.chosen()); if (b.empty) return;
    const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
    const f = { cw: (x, y) => [cx - (y - cy), cy + (x - cx)], ccw: (x, y) => [cx + (y - cy), cy - (x - cx)], mx: (x, y) => [2 * cx - x, y], my: (x, y) => [x, 2 * cy - y] }[kind];
    this.apply(e => ({ ...e, p: mapPts(e.p, f).map(v => rnd(v, 4)) }));
  }
  remove() { if (this.sel.size) this.api.commit(this.api.ents().filter(e => !this.sel.has(e.id))); }
  paste(list, off = 10) {
    const n = list.map(e => ({ ...e, id: uid(), p: e.p.map(v => v + off) })); if (!n.length) return;
    this.sel = new Set(n.map(e => e.id)); this.api.commit([...this.api.ents(), ...n]);
  }

  draw(c) {
    const v = this.v, E = this.ents(), s = v.s;
    const tr = () => { c.save(); c.translate(v.ox, v.oy); c.scale(s, s); };
    if (!this.tmp) { tr(); c.fillStyle = 'rgba(214,170,110,.16)'; c.fill(this.api.shape(), 'evenodd'); c.restore(); }
    const path = list => { c.beginPath(); for (const e of list) { const p = e.p; c.moveTo(...v.px(p[0], p[1])); e.k === 'c' ? c.bezierCurveTo(...v.px(p[2], p[3]), ...v.px(p[4], p[5]), ...v.px(p[6], p[7])) : c.lineTo(...v.px(p[2], p[3])); } };
    c.lineCap = 'round';
    for (const t of ['guide', 'crease', 'cut']) { path(E.filter(e => e.t === t && e.k !== 'm')); c.strokeStyle = COL[t]; c.lineWidth = t === 'guide' ? 1 : 1.5; c.setLineDash(t === 'crease' ? [7, 4] : t === 'guide' ? [2, 4] : []); c.stroke(); }
    c.setLineDash([]);
    const S = E.filter(e => this.sel.has(e.id));
    path(S.filter(e => e.k !== 'm')); c.strokeStyle = 'rgba(255,146,0,.75)'; c.lineWidth = 4; c.stroke();
    for (const e of E) if (e.k === 'm') {
      const [x, y] = v.px(...e.p); c.beginPath(); c.arc(x, y, 5, 0, 7); c.fillStyle = this.sel.has(e.id) ? '#ff9200' : '#3fb68b'; c.fill();
      v.label(x, y + 17, e.role === 'lid' ? 'КРЫШКА' : e.stand ? 'ОПОРА' : 'ДНО', '#3fb68b');
    }
    if (S.length && S.length <= 12) for (const e of S) if (e.k !== 'm') {
      if (e.k === 'c') { c.beginPath(); c.strokeStyle = '#ffb95c'; c.lineWidth = 1; c.moveTo(...v.px(e.p[0], e.p[1])); c.lineTo(...v.px(e.p[2], e.p[3])); c.moveTo(...v.px(e.p[6], e.p[7])); c.lineTo(...v.px(e.p[4], e.p[5])); c.stroke(); }
      for (const [x, y] of this.verts(e)) { const q = v.px(x, y); c.fillStyle = '#0f1115'; c.strokeStyle = '#ffa53d'; c.lineWidth = 1.5; c.fillRect(q[0] - 4, q[1] - 4, 8, 8); c.strokeRect(q[0] - 4, q[1] - 4, 8, 8); }
    }
    const tag = (a, b, text) => { const p = v.px((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); v.label(p[0], p[1] - 14, text); };
    if (S.length === 1 && S[0].k === 'l') { const p = S[0].p; tag([p[0], p[1]], [p[2], p[3]], fmt(Math.hypot(p[2] - p[0], p[3] - p[1])) + ' мм'); }
    const b = solidBox(E);
    if (!b.empty) {
      const [x0, y0] = v.px(b.x, b.y), [x1, y1] = v.px(b.x + b.w, b.y + b.h);
      c.strokeStyle = '#8492a4'; c.lineWidth = 1; c.beginPath(); c.moveTo(x0, y1 + 14); c.lineTo(x1, y1 + 14); c.moveTo(x1 + 14, y0); c.lineTo(x1 + 14, y1); c.stroke();
      v.label((x0 + x1) / 2, y1 + 14, fmt(b.w)); c.save(); c.translate(x1 + 14, (y0 + y1) / 2); c.rotate(Math.PI / 2); v.label(0, 0, fmt(b.h)); c.restore();
    }
    const d = this.drag;
    if (d?.m === 'box' && d.on) { const a = v.px(...d.w), q = v.px(...d.to); c.fillStyle = 'rgba(90,162,255,.12)'; c.strokeStyle = '#5aa2ff'; c.lineWidth = 1; c.setLineDash(q[0] < a[0] ? [4, 3] : []); c.fillRect(a[0], a[1], q[0] - a[0], q[1] - a[1]); c.strokeRect(a[0], a[1], q[0] - a[0], q[1] - a[1]); c.setLineDash([]); }
    if (d?.delta) { const q = v.px(d.g[0] + d.delta[0], d.g[1] + d.delta[1]); v.label(q[0], q[1] - 20, `ΔX ${fmt(d.delta[0])}  ΔY ${fmt(d.delta[1])}`); }
    const m = this.cur?.p, a = this.pts, l = a.at(-1);
    c.strokeStyle = this.tool === 'measure' ? '#b18cff' : COL[this.type]; c.lineWidth = 1.5;
    if (m && l) {
      const L = Math.hypot(m[0] - l[0], m[1] - l[1]); c.beginPath();
      if (this.tool === 'rect') { const p = v.px(...l), q = v.px(...m); c.strokeRect(p[0], p[1], q[0] - p[0], q[1] - p[1]); tag(l, m, `${fmt(Math.abs(m[0] - l[0]))} × ${fmt(Math.abs(m[1] - l[1]))}`); }
      else if (this.tool === 'circle') { c.arc(...v.px(...l), L * s, 0, 7); c.stroke(); tag(l, m, 'R ' + fmt(L)); }
      else if (this.tool === 'arc' && a.length === 2) { const r = arc3(a[0], a[1], m); if (r) { path(r.map(p => ({ k: 'c', p }))); c.stroke(); } }
      else { c.moveTo(...v.px(...l)); c.lineTo(...v.px(...m)); c.stroke(); tag(l, m, `${fmt(L)} мм · ${fmt((Math.atan2(l[1] - m[1], m[0] - l[0]) * 180 / Math.PI + 360) % 360)}°`); }
    }
    if (this.meas) { const [p, q] = this.meas; c.beginPath(); c.moveTo(...v.px(...p)); c.lineTo(...v.px(...q)); c.stroke(); tag(p, q, `${fmt(Math.hypot(q[0] - p[0], q[1] - p[1]))} мм · ΔX ${fmt(Math.abs(q[0] - p[0]))} · ΔY ${fmt(Math.abs(q[1] - p[1]))}`); }
    if (this.cur?.kind) { const q = v.px(...m); c.strokeStyle = '#2ecc8f'; c.lineWidth = 2; c.strokeRect(q[0] - 6, q[1] - 6, 12, 12); }
  }
}

function hits(a, b) { // пересечения a с b: параметр на a и точка
  const A = flat(a), B = flat(b), n = A.length - 1, out = [];
  for (let i = 0; i < n; i++) for (let j = 1; j < B.length; j++) { const r = segInt(A[i], A[i + 1], B[j - 1], B[j]); if (r) out.push({ t: (i + r.t) / n, p: [r.x, r.y] }); }
  return out;
}
