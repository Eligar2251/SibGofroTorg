// Коробка «под пиццу»: дно, четыре стенки, крышка на задней стенке, угловые клапаны.
// Тип A: уголки на боковых стенках, передняя стенка двойная.
// Тип B (0427): уголки на передней и задней стенках, боковые двойные.
import { analyze } from './fold.js';
import { uid, rnd, clamp } from './geom.js';

const hor = c => Math.abs(c.p[2] - c.p[0]) > Math.abs(c.p[3] - c.p[1]);
const area = p => p.order.reduce((s, f) => s + f.net, 0);
const at = (q, n) => (q.cs[0].p[n] + q.cs[0].p[n + 2]) / 2;
function nb(f) {
  const m = new Map();
  for (const l of f.links) { if (!m.has(l.f)) m.set(l.f, new Set()); m.get(l.f).add(l.c); }
  return [...m].map(([g, s]) => ({ f: g, cs: [...s], h: hor([...s][0]) }));
}
function box(f) {
  const x = f.rings[0].pts.map(p => p[0]), y = f.rings[0].pts.map(p => -p[1]);
  return { lo: [Math.min(...x), Math.min(...y)], hi: [Math.max(...x), Math.max(...y)] };
}
const far = (f, a, s) => s > 0 ? box(f).hi[a] : box(f).lo[a];
const mid = (f, a) => { const b = box(f); return (b.lo[a] + b.hi[a]) / 2; };

// Второй слой стенки: узкая полоска между двумя биговками и внутренняя панель
function roll(q, parent, a) {
  const n = nb(q.f).find(z => z.f !== parent && z.h === q.h);
  if (!n) return null;
  const b = box(n.f), m = nb(n.f).find(z => z.f !== q.f && z.h === q.h);
  if (m && b.hi[a] - b.lo[a] < 12) return { strip: n, inner: m, w: Math.abs(at(m, a) - at(n, a)) };
  return { strip: null, inner: n, w: 0 };
}

export function tray(part) {
  for (const B of [...part.order].sort((a, b) => b.net - a.net)) {
    const N = nb(B);
    if (N.length !== 4) continue;
    for (const h of [true, false]) {
      const i = h ? 1 : 0, j = 1 - i;
      const P = N.filter(n => n.h === h), S = N.filter(n => n.h !== h).sort((a, b) => at(a, j) - at(b, j));
      if (P.length !== 2) continue;
      for (const k of [0, 1]) {
        const K = P[k], F = P[1 - k], extI = Math.abs(at(K, i) - at(F, i)), extJ = Math.abs(at(S[0], j) - at(S[1], j));
        const T = nb(K.f).find(z => z.f !== B && z.h === h);
        if (!T) continue;
        const dir = Math.sign(at(K, i) - at(F, i));
        const tf = nb(T.f).find(z => z.f !== K.f && z.h === h);
        const te = tf ? at(tf, i) : far(T.f, i, dir);
        if (Math.abs(te - at(T, i)) < extI * 0.6) continue;

        const sub = q => nb(q.f).filter(z => z.f !== B && z.h !== q.h);
        const onS = S.map(sub), onP = [K, F].map(sub);
        const rF = roll(F, B, i), rS = S.map(s => roll(s, B, j));
        const strips = S.some((s, n) => onS[n].some(e => {
          const b = box(e.f);
          return b.hi[i] - b.lo[i] < 12 && nb(e.f).some(z => z.f !== s.f && z.h === h);
        }));
        const A = onS.every(e => e.length === 2) && !!rF?.strip && !strips;
        const C = onP.every(e => e.length === 2) && rS.every(Boolean);
        if (!A && !C) continue;

        const a = A ? i : j, c = 1 - a, near = A ? [K, F] : S;
        const ears = (A ? onS : onP).flatMap(l => [...l].sort((p, q) => at(p, a) - at(q, a)).map(q => {
          const hinge = at(q, a), s = Math.sign(mid(q.f, a) - hinge);
          const adj = near.reduce((m, n) => Math.abs(at(n, a) - hinge) < Math.abs(at(m, a) - hinge) ? n : m);
          const up = mid(q.f, c) > mid(adj.f, c), end = far(q.f, a, s);
          return {
            q, a, c, s, hinge, end, len: Math.abs(end - hinge),
            gap: (at(adj, a) - hinge) * s,
            level: far(adj.f, c, up ? 1 : -1), edge: far(q.f, c, up ? 1 : -1)
          };
        }));
        const w = A ? rF.w : Math.max(...rS.map(r => r.w));
        return {
          B, K, F, T, S, tf, te, rF, rS, ears, A, i, j, dir, extI, extJ,
          dep: Math.abs(at(T, i) - at(K, i)), d: w >= 1 ? clamp(Math.floor(w + 0.01) / 2, 0.5, 6) : null
        };
      }
    }
  }
  return null;
}

function single(an) {
  if (!an.parts.length) return null;
  const max = Math.max(...an.parts.map(area)), L = an.parts.filter(p => area(p) > max * 0.05);
  return L.length === 1 ? tray(L[0]) : null;
}

export function trayPrepare(ents, an) {
  const g = single(an);
  if (!g) return null;
  const M = new Map();
  const set = (q, stage, o = {}) => q && q.cs.forEach(c => M.set(c.id, {
    angle: typeof c.angle === 'number' ? c.angle : 90,
    stage: typeof c.stage === 'number' ? c.stage : stage,
    lid: typeof c.lid === 'boolean' ? c.lid : false,
    slide: 0, ...o
  }));
  const P = [g.K, g.F];
  (g.A ? g.S : P).forEach(q => set(q, 1));
  // Уголок прижимается к соседней стенке, чтобы второй слой не проходил сквозь него
  g.ears.forEach(e => set(e.q, 2, { slide: g.d ? rnd(clamp(e.gap - g.d, -3, 3), 2) : 0 }));
  (g.A ? P : g.S).forEach(q => set(q, 3));
  for (const r of [g.rF, ...g.rS]) if (r) { set(r.strip, 4); set(r.inner, 4); }
  nb(g.T.f).filter(q => q.f !== g.K.f && q.f !== g.tf?.f).forEach(q => set(q, 5));
  if (g.tf) {
    nb(g.tf.f).filter(q => q.f !== g.T.f).forEach(q => set(q, 5));
    set(g.tf, 6);
  }
  set(g.T, 7, { lid: true });
  const b = box(g.B);
  const mark = { id: uid(), k: 'm', t: 'guide', role: 'base', p: [0, 1].map(n => (b.lo[n] + b.hi[n]) / 2) };
  const rest = ents.filter(e => e.k !== 'm').map(e => M.has(e.id) ? { ...e, ...M.get(e.id) } : e);
  return { ents: [...rest, mark], d: g.d };
}

export function trayDetect(an) {
  const g = single(an);
  if (!g) return null;
  const d = g.d || 2;
  const I = g.extI - (g.A ? 4 : 1) * d, J = g.extJ - (g.A ? 1 : 11) * d, name = I > J ? 'L' : 'W';
  return {
    box: true, tray: name, X: [], Y: [],
    L: rnd(Math.max(I, J), 1), W: rnd(Math.min(I, J), 1), H: rnd(g.dep - d, 1),
    ear: g.ears.map(e => e.len / ((g.A ? g.extI : g.extJ) * g.dep))
  };
}

// Растягивается середина панели; края, прорези и отверстия сохраняют размер
function stretch(z, rigid) {
  const n = z.b - z.a, inset = Math.min(6, n * 0.25), end = z.b - inset;
  let pos = z.a + inset, free = [];
  for (const [lo, hi] of rigid) {
    if (hi < z.a || lo > z.b || hi - lo > n * 0.6) continue;
    const q = Math.min(lo, end);
    if (q > pos) free.push([pos, q]);
    pos = Math.max(pos, hi);
  }
  if (pos < end) free.push([pos, end]);
  let total = free.reduce((s, q) => s + q[1] - q[0], 0);
  if (!free.length || total + z.add < 2) { free = [[z.a, z.b]]; total = n; }
  return v => z.add * free.reduce((s, q) => s + clamp(v - q[0], 0, q[1] - q[0]), 0) / total;
}

export function trayResize(ents, R, dim, value) {
  const an = analyze(ents), g = single(an);
  if (!g) return { err: 'Конструкция больше не распознаётся. Проверь контур и биговки.' };
  const { i, j, dir } = g, delta = value - R[dim];
  const dH = dim === 'H' ? delta : 0, dI = dim === R.tray ? delta : 0, dJ = dim !== 'H' && dim !== R.tray ? delta : 0;
  const zone = (p, q, add) => ({ a: Math.min(p, q), b: Math.max(p, q), add });
  const high = (p, q) => { const k = Math.abs(p - q) / g.dep; return zone(p, q, dH * (k > 0.8 ? 1 : k)); };
  const wall = (q, r, a, s) => r
    ? [high(at(q, a), at(r.strip || r.inner, a)), high(at(r.inner, a), far(r.inner.f, a, s))]
    : [high(at(q, a), far(q.f, a, s))];

  const Z = [];
  Z[i] = [
    zone(g.te, at(g.T, i), dI), high(at(g.T, i), at(g.K, i)),
    zone(at(g.K, i), at(g.F, i), dI), ...wall(g.F, g.rF, i, -dir)
  ];
  if (g.tf) Z[i].push(high(g.te, far(g.tf.f, i, dir)));
  Z[j] = [zone(at(g.S[0], j), at(g.S[1], j), dJ), ...wall(g.S[0], g.rS[0], j, -1), ...wall(g.S[1], g.rS[1], j, 1)];
  if ([...Z[0], ...Z[1]].some(z => z.add < 0 && z.b - z.a + z.add < 8)) return { err: 'Размер слишком мал для этой заготовки.' };

  const holes = an.waste.map(box);
  const f = [0, 1].map(a => {
    const rigid = holes.map(q => [q.lo[a] - 0.5, q.hi[a] + 0.5]).sort((p, q) => p[0] - q[0]);
    const list = Z[a].map(z => stretch(z, rigid));
    return v => list.reduce((s, fn) => s + fn(v), v);
  });

  // Новая длина уголков: пропорционально коробке, но не дальше середины и соседних деталей
  const faces = an.parts.flatMap(p => p.order), ext0 = g.A ? g.extI : g.extJ, ext = ext0 + (g.A ? dI : dJ), dep = g.dep + dH;
  const keep = Array.isArray(R.ear) && R.ear.length === g.ears.length ? R.ear : g.ears.map(e => e.len / (ext0 * g.dep));
  const active = [];
  g.ears.forEach((e, n) => {
    const { a, c, s, level, edge } = e, start = f[a](e.hinge), now = Math.abs(f[a](e.end) - start);
    const lo = Math.min(level, edge) + 0.5, hi = Math.max(level, edge) - 0.5;
    const touch = ents.some(q => {
      if (q.k !== 'l' || q.t !== 'cut' || Math.abs(q.p[a] - e.end) > 0.3 || Math.abs(q.p[a + 2] - e.end) > 0.3) return false;
      const u = q.p[c] - level, v = q.p[c + 2] - level;
      return u * v < 0 || Math.min(Math.abs(u), Math.abs(v)) <= 0.3;
    });
    let room = touch ? now : Infinity;
    if (!touch) for (const q of faces) {
      if (q === e.q.f) continue;
      const b = box(q), edgeA = s > 0 ? b.lo[a] : b.hi[a];
      if (b.hi[c] > lo && b.lo[c] < hi && (edgeA - e.end) * s > -0.5) room = Math.min(room, Math.max(now, Math.abs(f[a](edgeA) - start) - 3));
    }
    let len = Math.max(5, Math.min(keep[n] * ext * dep, ext / 2 - 1, room));
    if (touch && now <= ext / 2 - 1 && Math.abs(len - now) < Math.max(2, now * 0.05)) len = now;
    if (Math.abs(len - now) > 0.01) active.push({ ...e, start, to: len });
  });

  const side = (e, v) => (v - e.level) * Math.sign(e.edge - e.level), along = (e, v) => (v - e.hinge) * e.s;
  const inside = (e, p, eps) => side(e, p[e.c]) > eps && side(e, p[e.c]) < Math.abs(e.edge - e.level) + 0.3 &&
    along(e, p[e.a]) > eps && along(e, p[e.a]) < e.len + 0.3;

  // Общий торец уголка и стенки делится, чтобы они двигались независимо
  const src = ents.flatMap(q => {
    if (q.k !== 'l' || q.t !== 'cut') return [q];
    for (const { a, c, end, level } of active) {
      if (Math.abs(q.p[a] - end) > 0.3 || Math.abs(q.p[a + 2] - end) > 0.3) continue;
      const u = q.p[c] - level, v = q.p[c + 2] - level;
      if (u * v >= 0 || Math.min(Math.abs(u), Math.abs(v)) <= 0.3) continue;
      const m = []; m[a] = (q.p[a] + q.p[a + 2]) / 2; m[c] = level;
      return [{ ...q, p: [q.p[0], q.p[1], ...m] }, { ...q, id: uid(), p: [...m, q.p[2], q.p[3]] }];
    }
    return [q];
  });

  const out = src.map(q => {
    const n = q.p.length, ends = [[q.p[0], q.p[1]], [q.p[n - 2], q.p[n - 1]]];
    const mine = q.k === 'm' ? [] : active.filter(e => ends.some(p => inside(e, p, 0.3)));
    const p = [];
    for (let k = 0; k < n; k += 2) {
      const pt = [q.p[k], q.p[k + 1]], r = [f[0](pt[0]), f[1](pt[1])];
      const e = mine.find(x => inside(x, pt, -0.3));
      if (e) r[e.a] = e.start + e.s * along(e, pt[e.a]) / e.len * e.to;
      p.push(rnd(r[0], 4), rnd(r[1], 4));
    }
    return { ...q, p };
  });
  return { ents: out, R: { ...R, [dim]: value, ear: keep } };
}
