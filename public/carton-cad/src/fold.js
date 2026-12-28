// Чертёж → панели → дерево сгибов → положение каждой панели в 3D.
import { flat, segDist, segInt, inRing, clamp } from './geom.js';

const TOL = 0.2, MERGE = 0.1;

export function analyze(ents) {
  // Y переворачивается: внутренняя сторона картона (+Z) смотрит на зрителя
  const segs = [];
  for (const e of ents) {
    if (e.k === 'm' || e.t === 'guide') continue;
    const f = flat(e);
    for (let i = 1; i < f.length; i++) {
      const a = [f[i - 1][0], -f[i - 1][1]], b = [f[i][0], -f[i][1]];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) continue;
      segs.push({ a, b, c: e.t === 'crease' ? e : null, x0: Math.min(a[0], b[0]) - TOL, x1: Math.max(a[0], b[0]) + TOL, y0: Math.min(a[1], b[1]) - TOL, y1: Math.max(a[1], b[1]) + TOL });
    }
  }
    // Биговка, не дошедшая до линии до 3 мм, продлевается до неё
  for (const s of segs) {
    if (!s.c || s.c.k !== 'l') continue;
    for (const [end, other] of [['a', 'b'], ['b', 'a']]) {
      const p = s[end], o = s[other], l = Math.hypot(p[0] - o[0], p[1] - o[1]);
      if (segs.some(q => q !== s && segDist(p[0], p[1], q.a[0], q.a[1], q.b[0], q.b[1]).d < TOL)) continue;
      const far = [p[0] + (p[0] - o[0]) / l * 3, p[1] + (p[1] - o[1]) / l * 3];
      let best = null;
      for (const q of segs) {
        const x = q !== s && segInt(p, far, q.a, q.b);
        if (x && (!best || x.t < best.t)) best = x;
      }
      if (best) s[end] = [best.x, best.y];
    }
    s.x0 = Math.min(s.a[0], s.b[0]) - TOL; s.x1 = Math.max(s.a[0], s.b[0]) + TOL;
    s.y0 = Math.min(s.a[1], s.b[1]) - TOL; s.y1 = Math.max(s.a[1], s.b[1]) + TOL;
  }
  const N = [], grid = new Map(); 

  const node = p => {
    const cx = Math.round(p[0] / MERGE), cy = Math.round(p[1] / MERGE);
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      for (const n of grid.get((cx + i) + '_' + (cy + j)) || []) if (Math.hypot(N[n][0] - p[0], N[n][1] - p[1]) < MERGE) return n;
    }
    N.push([p[0], p[1]]);
    const key = cx + '_' + cy;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(N.length - 1);
    return N.length - 1;
  };
  for (const s of segs) { s.na = node(s.a); s.nb = node(s.b); s.sp = [{ t: 0, n: s.na }, { t: 1, n: s.nb }]; }
  for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
    const s = segs[i], q = segs[j];
    if (s.x0 > q.x1 || q.x0 > s.x1 || s.y0 > q.y1 || q.y0 > s.y1) continue;
    let near = false;
    const touch = (S, p, n) => {
      const r = segDist(p[0], p[1], S.a[0], S.a[1], S.b[0], S.b[1]);
      if (r.d < TOL) { near = true; if (n !== S.na && n !== S.nb) S.sp.push({ t: r.t, n }); }
    };
    touch(s, q.a, q.na); touch(s, q.b, q.nb); touch(q, s.a, s.na); touch(q, s.b, s.nb);
    if (!near) {
      const x = segInt(s.a, s.b, q.a, q.b);
      if (x) { const n = node([x.x, x.y]); s.sp.push({ t: x.t, n }); q.sp.push({ t: x.u, n }); }
    }
  }
  const emap = new Map();
  for (const s of segs) {
    s.sp.sort((a, b) => a.t - b.t);
    for (let i = 1; i < s.sp.length; i++) {
      const u = s.sp[i - 1].n, v = s.sp[i].n;
      if (u === v) continue;
      const key = Math.min(u, v) + '_' + Math.max(u, v), old = emap.get(key);
      if (!old) emap.set(key, { u, v, c: s.c }); else if (!s.c) old.c = null;
    }
  }
  // Отсечение висячих линий (надрезы, незамкнутые концы)
  let edges = [...emap.values()];
  const inc = N.map(() => new Set());
  edges.forEach(e => { inc[e.u].add(e); inc[e.v].add(e); });
  const loose = [], queue = N.map((_, i) => i).filter(i => inc[i].size === 1);
  while (queue.length) {
    const n = queue.pop();
    if (inc[n].size !== 1) continue;
    const e = [...inc[n]][0], m = e.u === n ? e.v : e.u;
    inc[n].delete(e); inc[m].delete(e); e.dead = true; loose.push(e);
    if (inc[m].size === 1) queue.push(m);
  }
  edges = edges.filter(e => !e.dead);
  // Полурёбра и обход граней
  const from = h => h & 1 ? edges[h >> 1].v : edges[h >> 1].u, to = h => from(h ^ 1);
  const out = N.map(() => []);
  for (let h = 0; h < edges.length * 2; h++) out[from(h)].push(h);
  const ang = h => { const a = N[from(h)], b = N[to(h)]; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
  const pos = new Int32Array(edges.length * 2);
  out.forEach(l => { l.sort((a, b) => ang(a) - ang(b)); l.forEach((h, i) => { pos[h] = i; }); });
  const next = h => { const l = out[to(h)]; return l[(pos[h ^ 1] - 1 + l.length) % l.length]; };
  const comp = N.map((_, i) => i), find = i => { while (comp[i] !== i) i = comp[i] = comp[comp[i]]; return i; };
  edges.forEach(e => { comp[find(e.u)] = find(e.v); });
  const seen = new Uint8Array(edges.length * 2), hf = new Array(edges.length * 2).fill(null), faces = [], outers = [];
  for (let h0 = 0; h0 < seen.length; h0++) {
    if (seen[h0]) continue;
    const hs = [];
    let h = h0, area = 0;
    do {
      seen[h] = 1; hs.push(h);
      const a = N[from(h)], b = N[to(h)];
      area += (a[0] * b[1] - b[0] * a[1]) / 2;
      h = next(h);
    } while (h !== h0);
    const ring = { pts: hs.map(x => N[from(x)]), cre: hs.map(x => !!edges[x >> 1].c) }, g = find(from(h0));
    if (area > 0.05) {
      const f = { rings: [ring], area, hs, g, links: [], cuts: [], nested: false };
      hs.forEach(x => { hf[x] = f; });
      faces.push(f);
    } else if (area < -0.05) outers.push({ ring, g, area });
  }
  const container = (p, g) => {
    let best = null;
    for (const f of faces) if (f.g !== g && (!best || f.area < best.area) && inRing(f.rings[0].pts, p[0], p[1])) best = f;
    return best;
  };
  const nested = new Set();
  const homes = outers.map(o => container(o.ring.pts[0], o.g));
  outers.forEach((o, i) => { if (homes[i]) { homes[i].rings.push(o.ring); homes[i].hole = (homes[i].hole || 0) - o.area; nested.add(o.g); } });
  faces.forEach(f => { f.net = f.area - (f.hole || 0); f.nested = nested.has(f.g); });
  // Связи через биговки
  edges.forEach((e, i) => {
    const A = hf[2 * i], B = hf[2 * i + 1];
    if (!e.c || !A || !B || A === B) return;
    A.links.push({ f: B, h: 2 * i + 1, c: e.c });
    B.links.push({ f: A, h: 2 * i, c: e.c });
  });
  const contains = (f, x, y) => inRing(f.rings[0].pts, x, y) && !f.rings.slice(1).some(r => inRing(r.pts, x, y));
  const marks = ents.filter(e => e.k === 'm'), parts = [], waste = [], used = new Set();
  for (const f0 of faces) {
    if (used.has(f0)) continue;
    const group = [f0]; used.add(f0);
    for (let i = 0; i < group.length; i++) for (const l of group[i].links) if (!used.has(l.f)) { used.add(l.f); group.push(l.f); }
    if (group.length === 1 && (f0.nested || f0.hs.every(h => hf[h ^ 1]))) { waste.push(f0); f0.waste = true; continue; }
    let root = null, mark = null;
    for (const m of marks) { const f = group.find(x => contains(x, m.p[0], -m.p[1])); if (f) { root = f; mark = m; break; } }
    if (!root) root = group.reduce((a, b) => b.net > a.net ? b : a);
    parts.push(tree(root, mark, group, N, from, to));
  }
  for (const e of loose) if (!e.c) {
    const a = N[e.u], b = N[e.v], f = faces.find(x => !x.waste && contains(x, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2));
    if (f) f.cuts.push([a, b]);
  }
  const outline = [];
  edges.forEach((e, i) => {
    const A = hf[2 * i], B = hf[2 * i + 1];
    if ((A && !A.waste && !B) || (B && !B.waste && !A)) outline.push([N[e.u][0], -N[e.u][1], N[e.v][0], -N[e.v][1]]);
  });
  const warnings = [], len = e => Math.hypot(N[e.u][0] - N[e.v][0], N[e.u][1] - N[e.v][1]);
  const badFold = new Set(loose.filter(e => e.c && len(e) > 1).map(e => e.c.id)).size;
  const onEdge = new Set(edges.filter((e, i) => e.c && len(e) > 1 && (!hf[2 * i] || !hf[2 * i + 1])).map(e => e.c.id)).size;
  if (!parts.length && segs.length) warnings.push('Внешний контур не замкнут — панели не найдены.');
  if (badFold) warnings.push(`Биговок, не доходящих до контура: ${badFold}. Они не сгибаются в 3D.`);
  if (onEdge) warnings.push(`Биговок на внешнем крае без реза: ${onEdge}.`);
  return { faces: faces.filter(f => !f.waste), parts, waste, outline, area: faces.reduce((s, f) => s + (f.waste ? 0 : f.net), 0), warnings };
}

function tree(root, mark, group, N, from, to) {
  root.parent = null; root.depth = 0;
  const order = [root], seen = new Set(order);
  for (let i = 0; i < order.length; i++) {
    const p = order[i], kids = new Map();
    for (const l of p.links) if (!seen.has(l.f)) { if (!kids.has(l.f)) kids.set(l.f, []); kids.get(l.f).push(l); }
    for (const [f, ls] of kids) {
      seen.add(f); order.push(f);
      const es = ls.map(l => [N[from(l.h)], N[to(l.h)], l.c]);
      const len = e => Math.hypot(e[1][0] - e[0][0], e[1][1] - e[0][1]);
      const m = es.reduce((a, b) => len(b) > len(a) ? b : a), q = len(m);
      f.parent = p; f.depth = p.depth + 1; f.strip = null;
      f.hinge = { a: m[0], u: [(m[1][0] - m[0][0]) / q, (m[1][1] - m[0][1]) / q], es, c: m[2] };
      const ph = p.hinge;
      if (p.parent && Math.abs(ph.u[0] * f.hinge.u[1] - ph.u[1] * f.hinge.u[0]) < 0.02) {
        let vx = ph.a[0] - m[0][0], vy = ph.a[1] - m[0][1];
        const k = vx * ph.u[0] + vy * ph.u[1]; vx -= ph.u[0] * k; vy -= ph.u[1] * k;
        const s = Math.hypot(vx, vy);
        if (s > 0.01) f.strip = { s, x: vx / s, y: vy / s };
      }
    }
  }
  // Очередь: из свойств биговки, иначе по удалённости от дна; большая панель за стенкой — крышка
  let max = 1;
  for (const f of order.slice(1)) max = Math.max(max, f.depth);
  for (const f of order.slice(1)) {
    const c = f.hinge.c, auto = c.stage == null;
    f.lid = c.lid ?? (auto && f.depth === 2 && f.net > 0.6 * root.net);
    f.stage = c.stage ?? (f.lid ? max + 1 : f.depth);
  }
  const xs = root.rings[0].pts.map(p => p[0]), ys = root.rings[0].pts.map(p => p[1]);
  return { root, mark, order, role: mark?.role || 'base', center: [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2] };
}

// Матрицы 3×4, построчно
export const app = (m, x, y, z) => [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];
function mul(a, b) {
  const r = new Array(12);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 4; j++) {
    r[i * 4 + j] = a[i * 4] * b[j] + a[i * 4 + 1] * b[4 + j] + a[i * 4 + 2] * b[8 + j] + (j === 3 ? a[i * 4 + 3] : 0);
  }
  return r;
}
const move = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z];
function rot(p, u, a) { // вокруг прямой через p вдоль u (в плоскости листа)
  const c = Math.cos(a), s = Math.sin(a), k = 1 - c, [x, y] = u;
  const r = [c + x * x * k, x * y * k, y * s, 0, x * y * k, c + y * y * k, -x * s, 0, -y * s, x * s, c, 0];
  const q = app(r, p[0], p[1], 0);
  r[3] = p[0] - q[0]; r[7] = p[1] - q[1]; r[11] = -q[2];
  return r;
}

export function stages(an) {
  let n = 1;
  for (const p of an.parts) { n = Math.max(n, p.mark?.stage || 1); for (const f of p.order.slice(1)) n = Math.max(n, f.stage); }
  return n;
}

export function pose(an, { T, open, d }) {
  const n = stages(an), RAD = Math.PI / 180;
  const st = s => { const t = clamp(T * n - (s - 1), 0, 1); return t * t * (3 - 2 * t); };
  const base = an.parts.find(p => p.role !== 'lid');
  let top = 0;
  for (const part of [...an.parts].sort((a, b) => (a.role === 'lid') - (b.role === 'lid'))) {
    let M = move(0, 0, 0);
    const c = part.center;
    if (part.mark?.stand) M = rot(c, [1, 0], 90 * RAD * st(1));
    if (part.role === 'lid' && base) {
      const s = st(part.mark.stage || 1), b = base.center;
      const lift = s * (top + 0.3 + open / 120 * 1.6 * top) + Math.sin(Math.PI * s) * top;
      M = mul(move((b[0] - c[0]) * s, (b[1] - c[1]) * s, lift), rot(c, [0, 1], Math.PI * s));
    }
    part.root.M = M;
    for (const f of part.order.slice(1)) {
      const full = (f.hinge.c.angle ?? 90) - (f.lid ? open : 0), th = full * st(f.stage);
      f.th = th * RAD; f.shift = 0;
      let P = f.parent.M;
      // Двойная биговка: возврат ложится вплотную к клапану толщиной d
      if (f.strip && f.strip.s < 3 * d && full > 60 && (f.parent.hinge.c.angle ?? 90) > 60) {
        f.shift = Math.max(0, f.strip.s - d) * clamp(th / 90, 0, 1);
        P = mul(P, move(f.strip.x * f.shift, f.strip.y * f.shift, 0));
      }
      const slide = (f.hinge.c.slide || 0) * clamp(th / 90, 0, 1);
      if (slide) P = mul(P, move(-f.hinge.u[1] * slide, f.hinge.u[0] * slide, 0));
      f.M = mul(P, rot(f.hinge.a, f.hinge.u, f.th));
    }
    if (part === base) for (const f of part.order) for (const p of f.rings[0].pts) top = Math.max(top, app(f.M, p[0], p[1], 0)[2]);
  }
}

export function bounds(an, d) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const part of an.parts) for (const f of part.order) for (const p of f.rings[0].pts) for (const z of [0, -d]) {
    const q = app(f.M, p[0], p[1], z);
    for (let i = 0; i < 3; i++) { lo[i] = Math.min(lo[i], q[i]); hi[i] = Math.max(hi[i], q[i]); }
  }
  if (lo[0] === Infinity) return { lo: [0, 0, 0], hi: [100, 100, 10], empty: true };
  return { lo, hi };
}

// Триангуляция полосами: устойчива к вырезам и невыпуклым контурам
export function tris(f) {
  if (f.tris) return f.tris;
  const es = [], ys = [];
  for (const r of f.rings) r.pts.forEach((a, i) => {
    const b = r.pts[(i + 1) % r.pts.length];
    ys.push(a[1]);
    if (Math.abs(a[1] - b[1]) > 1e-7) es.push(a[1] < b[1] ? [a, b] : [b, a]);
  });
  ys.sort((a, b) => a - b);
  const res = [];
  let y0 = ys[0];
  for (const y1 of ys) {
    if (y1 - y0 < 1e-6) continue;
    const mid = (y0 + y1) / 2, X = (e, y) => e[0][0] + (e[1][0] - e[0][0]) * (y - e[0][1]) / (e[1][1] - e[0][1]);
    const act = es.filter(e => e[0][1] < mid && e[1][1] > mid).map(e => [X(e, mid), X(e, y0), X(e, y1)]).sort((a, b) => a[0] - b[0]);
    for (let i = 0; i + 1 < act.length; i += 2) {
      const l = act[i], r = act[i + 1], A = [l[1], y0], B = [r[1], y0], C = [r[2], y1], D = [l[2], y1];
      res.push([A, B, C], [A, C, D]);
    }
    y0 = y1;
  }
  return (f.tris = res);
}
