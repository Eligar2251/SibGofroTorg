// Изменение размеров импортированной коробки: зоны между биговками привязаны к L, W, H
import { solidBox, mapPts, rnd } from './geom.js';
import { wrapDetect, wrapResize } from './wrap.js';

export const KINDS = [['', 'не менять'], ['L', 'длина L'], ['W', 'ширина W'], ['H', 'высота H'], ['L2', 'L / 2'], ['W2', 'W / 2']];
const size = z => z.b - z.a;
const near = (a, b, k = 0.1) => Math.abs(a - b) <= Math.max(8, k * Math.max(a, b));

function axis(ents, box, i, thr) {
  const lo = i ? box.y : box.x, hi = lo + (i ? box.h : box.w), other = i ? box.w : box.h, lines = [];
  for (const e of ents) {
    if (e.t !== 'crease' || e.k !== 'l' || Math.abs(e.p[i] - e.p[i + 2]) > 0.5) continue;
    lines.push({ v: (e.p[i] + e.p[i + 2]) / 2, len: Math.abs(e.p[1 - i] - e.p[3 - i]) });
  }
  lines.sort((a, b) => a.v - b.v);
  const sum = [];
  for (const l of lines) {
    const q = sum.at(-1);
    if (q && l.v - q.v < 0.5) q.len += l.len; else sum.push({ ...l });
  }
  const pts = [lo, ...sum.filter(l => l.len >= other * 0.08).map(l => l.v), hi].sort((a, b) => a - b);
  // Близкие биговки образуют один сгиб, его ширина не меняется
  const bands = [];
  for (const v of pts) {
    const q = bands.at(-1);
    if (q && v - q.b < thr) q.b = v; else bands.push({ a: v, b: v });
  }
  return bands.slice(1).map((q, n) => ({ a: bands[n].b, b: q.a, k: '' }));
}

export function detect(ents, an, d) {
  const box = solidBox(ents);
  if (box.empty || !an.parts.length) return { err: 'Контур не замкнут, размеры коробки не определить.' };
  const wrap = wrapDetect(an);
  if (wrap) return wrap;
  const area = p => p.order.reduce((s, f) => s + f.net, 0);
  const parts = [...an.parts].sort((a, b) => area(b) - area(a));
  if (parts[1] && area(parts[1]) > area(parts[0]) * 0.05) return { err: 'В чертеже несколько деталей. Оставь одну и нажми «Определить размеры».' };
  const thr = Math.max(6, 3.2 * d), X = axis(ents, box, 0, thr), Y = axis(ents, box, 1, thr);
  if (X.length < 2 && Y.length < 2) return { err: 'Биговки не найдены. Переведи линии сгиба в тип «Биговка» и нажми «Определить размеры».' };

  // Клапанная коробка: стенки L, W, L, W и клапаны W/2
  for (const [A, B] of [[X, Y], [Y, X]]) {
    if (B.length !== 3) continue;
    for (let s = 0; s + 3 < A.length; s++) {
      const [a, b, c, e] = A.slice(s, s + 4).map(size), half = Math.min(a, b) / 2;
      if (!near(a, c, 0.05) || !near(b, e, 0.05) || !near(size(B[0]), half) || !near(size(B[2]), half)) continue;
      const q = a >= b ? ['L', 'W'] : ['W', 'L'];
      for (let n = 0; n < 4; n++) A[s + n].k = q[n % 2];
      B[0].k = B[2].k = 'W2'; B[1].k = 'H';
      return { L: rnd(Math.max(a, b), 2), W: rnd(Math.min(a, b), 2), H: rnd(size(B[1]), 2), X, Y };
    }
  }

  // Лоток или коробка с крышкой: дно и стенки вокруг него
  const c = parts[0].center;
  const find = (Z, v) => {
    const dist = z => Math.max(z.a - v, v - z.b, 0);
    return Z.reduce((m, z, i) => dist(z) < dist(Z[m]) ? i : m, 0);
  };
  const ix = find(X, c[0]), iy = find(Y, -c[1]), sx = size(X[ix]), sy = size(Y[iy]);
  const kx = sx > sy ? 'L' : 'W', ky = sx > sy ? 'W' : 'L';
  const walls = [X[ix - 1], X[ix + 1], Y[iy - 1], Y[iy + 1]].filter(Boolean).map(size).sort((a, b) => a - b);
  const H = walls[Math.floor(walls.length / 2)];
  const mark = (Z, base, k, s) => Z.forEach((z, i) => {
    const v = size(z);
    if (i === base) z.k = k;
    else if (Math.abs(i - base) === 1 && near(v, H, 0.15)) z.k = 'H';
    else {
      const best = Math.abs(v - s) < Math.abs(v - H) ? [k, s] : ['H', H];
      z.k = near(v, best[1]) ? best[0] : '';
    }
  });
  mark(X, ix, kx, sx); mark(Y, iy, ky, sy);
  return { L: rnd(Math.max(sx, sy), 2), W: rnd(Math.min(sx, sy), 2), H: rnd(H, 2), X, Y };
}

export function resize(ents, R, dim, value) {
  if (R.box) return wrapResize(ents, R, dim, value);
  const delta = value - R[dim];
  const add = z => z.k === dim ? delta : z.k === dim + '2' ? delta / 2 : 0;
  const all = [...R.X, ...R.Y];
  if (!all.some(z => z.k === dim || z.k === dim + '2')) return { err: `Размер ${dim} не привязан ни к одной зоне. Открой «Настроить зоны».` };
  if (all.some(z => add(z) && size(z) + add(z) < 5)) return { err: 'Размер слишком мал для этой заготовки.' };
  const map = Z => v => Z.reduce((s, z) => s + (v >= z.b ? add(z) : v > z.a ? add(z) * (v - z.a) / size(z) : 0), v);
  const fx = map(R.X), fy = map(R.Y);
  const move = (Z, f) => Z.map(z => ({ ...z, a: f(z.a), b: f(z.b) }));
  return {
    ents: ents.map(e => ({ ...e, p: mapPts(e.p, (x, y) => [rnd(fx(x), 4), rnd(fy(y), 4)]) })),
    R: { ...R, [dim]: value, X: move(R.X, fx), Y: move(R.Y, fy) }
  };
}

export function cleanR(R) {
  const N = Number.isFinite, ks = KINDS.map(k => k[0]);
  const ok = Z => Array.isArray(Z) && Z.every(z => z && N(z.a) && N(z.b) && z.b > z.a && ks.includes(z.k));
  if (!R || ![R.L, R.W, R.H].every(N) || !ok(R.X) || !ok(R.Y)) return null;
  const copy = Z => Z.map(({ a, b, k }) => ({ a, b, k }));
    return {
    L: R.L, W: R.W, H: R.H, X: copy(R.X), Y: copy(R.Y), box: !!R.box,
    tray: ['L', 'W'].includes(R.tray) ? R.tray : undefined,
    low: N(R.low) ? R.low : undefined,
    ear: Array.isArray(R.ear) && R.ear.every(N) ? R.ear : undefined
  };
}