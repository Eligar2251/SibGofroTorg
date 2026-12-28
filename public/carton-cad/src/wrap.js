// Коробка-обёртка: перед – дно – зад – крышка, двойные боковины на задней стенке.
// Крышка цельная или из двух половин. Поддерживаются одинаковые коробки в ряд.
import { analyze } from './fold.js';
import { tray, trayPrepare, trayDetect, trayResize } from './tray.js';
import { inRing, uid, rnd, clamp } from './geom.js';

const hor = c => Math.abs(c.p[2] - c.p[0]) > Math.abs(c.p[3] - c.p[1]);
const area = p => p.order.reduce((s, f) => s + f.net, 0);
function nb(f) {
  const m = new Map();
  for (const l of f.links) { if (!m.has(l.f)) m.set(l.f, new Set()); m.get(l.f).add(l.c); }
  return [...m].map(([g, s]) => ({ f: g, cs: [...s], h: hor([...s][0]) }));
}
function box(f) {
  const x = f.rings[0].pts.map(p => p[0]), y = f.rings[0].pts.map(p => -p[1]);
  return { lo: [Math.min(...x), Math.min(...y)], hi: [Math.max(...x), Math.max(...y)] };
}

function recognize(part) {
  if (tray(part)) return null;
  for (const B of part.order) {
    const N = nb(B);
    if (N.length !== 2 || N[0].h !== N[1].h) continue;
    const h = N[0].h, i = h ? 1 : 0, j = 1 - i;
    const sides = N.map(n => nb(n.f).filter(q => q.h !== h));
    if (sides.some(s => s.length !== 2)) continue;
    const rich = sides.map(s => s.every(q => nb(q.f).length >= 2));
    const leaf = sides.map(s => s.every(q => nb(q.f).length === 1));
    const k = rich[0] && leaf[1] ? 0 : rich[1] && leaf[0] ? 1 : -1;
    if (k < 0) continue;

    const K = N[k], F = N[1 - k], b = box(B);
    const at = (q, n) => (q.cs[0].p[n] + q.cs[0].p[n + 2]) / 2;
    const bk = at(K, i), bf = at(F, i), dir = Math.sign(bk - bf);
    const far = (f, s) => s > 0 ? box(f).hi[i] : box(f).lo[i];
    const big = q => q.cs.reduce((s, c) => s + Math.abs(c.p[j] - c.p[j + 2]), 0) > 0.6 * (b.hi[j] - b.lo[j]);
    const next = n => nb(n.f).filter(q => q.h === h && q.f !== B);
    const T = next(K).find(big), T2 = next(F).find(big), locks = next(F).filter(q => !big(q));
    const byJ = (p, q) => at(p, j) - at(q, j);
    const S = [...sides[k]].sort(byJ), G = [...sides[1 - k]].sort(byJ);

    const walls = S.map(s => {
      const q = box(s.f), mid = (q.lo[i] + q.hi[i]) / 2;
      const sub = nb(s.f).filter(z => z.f !== K.f && z.h === h);
      const top = sub.find(z => (at(z, i) - mid) * dir > 0), low = sub.find(z => (at(z, i) - mid) * dir < 0);
      let roll = top;
      if (top) {
        const t = box(top.f), more = nb(top.f).find(z => z.f !== s.f && z.h === h);
        if (more && t.hi[i] - t.lo[i] < 12) roll = more;
      }
      return { s, top, roll, low };
    });
    if (!walls[0].top) continue;

    const end = (lid, own, s) => {
      const t = nb(lid.f).find(q => q.f !== own.f && q.h === h);
      return t ? at(t, i) : far(lid.f, s);
    };
    const w = walls[0], wing = G[0];
    const wingPts = wing.f.rings[0].pts.map(p => [p[0], -p[1]]).filter(p => p[j] <= b.lo[j] + 0.3).map(p => p[i]);
    const gb = G.map(q => box(q.f)), sb = S.map(q => box(q.f));
    return {
      B, K, F, T, T2, locks, S, G, walls, i, j, dir, b, bk, bf,
      kt: T ? at(T, i) : far(K.f, dir),
      ft: T2 ? at(T2, i) : far(wing.f, -dir),
      te: T && end(T, K, dir), t2e: T2 && end(T2, F, -dir),
      lock: locks.length ? at(locks[0], i) : null,
      low: w.low ? at(w.low, i) : null, lowE: w.low ? far(w.low.f, -dir) : null,
      top: at(w.top, i), rs: at(w.roll, i), re: far(w.roll.f, dir),
      wingE: dir > 0 ? Math.max(...wingPts) : Math.min(...wingPts),
      w0: at(G[0], j), w1: at(G[1], j), s0: at(S[0], j), s1: at(S[1], j),
      out0: Math.max(gb[0].lo[j], sb[0].lo[j]), out1: Math.min(gb[1].hi[j], sb[1].hi[j])
    };
  }
  return null;
}

function family(an) {
  if (!an.parts.length) return null;
  const max = Math.max(...an.parts.map(area));
  const list = an.parts.filter(p => area(p) > max * 0.05).map(recognize);
  if (list.some(g => !g)) return null;
  const a = list[0], keys = ['bk', 'bf', 'kt', 'ft', 'top', 'rs', 're'];
  const same = g => g.i === a.i && g.dir === a.dir && !!g.T2 === !!a.T2 &&
    keys.every(k => Math.abs(g[k] - a[k]) < 1) && Math.abs((g.w1 - g.w0) - (a.w1 - a.w0)) < 1;
  return list.every(same) ? list : null;
}

function thickness(g) {
  const v = g.low == null ? 0 : Math.abs(g.low - g.bk);
  return v >= 0.5 && v <= 8 ? rnd(v, 1) : null;
}

// Углы и очередь сгибов записываются в сами биговки, поэтому их можно менять вручную
export function prepare(ents, an) {
  const pizza = trayPrepare(ents, an);
  if (pizza) return pizza;
  const list = an.parts.map(recognize).filter(Boolean);
  if (!list.length) return null;
  const M = new Map(), marks = [];
  // Ручные значения на самой биговке (после правок пользователя или
  // загрузки с сайта) не затираем авто-определением.
  const set = (q, angle, stage, lid = false) => q && q.cs.forEach(c => M.set(c.id, {
    angle: typeof c.angle === 'number' ? c.angle : angle,
    stage: typeof c.stage === 'number' ? c.stage : stage,
    lid: typeof c.lid === 'boolean' ? c.lid : lid
  }));
  for (const g of list) {
    set(g.K, 90, 2); set(g.F, 90, 2);
    g.G.forEach(q => set(q, 90, 3));
    g.S.forEach(q => set(q, 90, 4));
    for (const w of g.walls) {
      set(w.low, 90, 1); set(w.top, 90, 5);
      if (w.roll !== w.top) set(w.roll, 90, 5);
    }
    for (const [lid, own] of [[g.T, g.K], [g.T2, g.F]]) if (lid) {
      nb(lid.f).filter(q => q.f !== own.f).forEach(q => set(q, 90, 6));
      set(lid, 90, 7, true);
    }
    for (const q of g.locks) {
      nb(q.f).filter(z => z.f !== g.F.f).forEach(z => set(z, 0, 6));
      set(q, 0, 6);
    }
    marks.push({ id: uid(), k: 'm', t: 'guide', role: 'base', p: [0, 1].map(n => (g.b.lo[n] + g.b.hi[n]) / 2) });
  }
  const rest = ents.filter(e => e.k !== 'm' || e.role === 'lid').map(e => M.has(e.id) ? { ...e, ...M.get(e.id) } : e);
  return { ents: [...rest, ...marks], d: thickness(list[0]) };
}

export function wrapDetect(an) {
  const pizza = trayDetect(an);
  if (pizza) return pizza;
  const list = family(an);
  if (!list) return null;
  const g = list[0], d = thickness(g) || 2;
  return {
    box: true, X: [], Y: [],
    L: rnd(g.w1 - g.w0 - 2 * d, 1), W: rnd(Math.abs(g.bk - g.bf) - d, 1),
    H: rnd(Math.abs(g.top - (g.low ?? g.bk)), 1)
  };
}

export function wrapResize(ents, R, dim, value) {
  if (R.tray) return trayResize(ents, R, dim, value);
  const list = family(analyze(ents));
  if (!list) return { err: 'Конструкция больше не распознаётся. Проверь контур и биговки.' };
  const g = list[0], { i, j } = g, delta = value - R[dim];
  const dL = dim === 'L' ? delta : 0, dW = dim === 'W' ? delta : 0, dH = dim === 'H' ? delta : 0;

  // Растягивается середина панели; край у замка не тянется (замковая зона — ниже)
  const zone = (p, q, add, ip = 6, iq = 6) => {
    const n = Math.abs(q - p), s = Math.sign(q - p);
    const u = p + s * Math.min(ip, n * 0.25), v = q - s * Math.min(iq, n * (iq > 6 ? 0.6 : 0.25));
    return { a: Math.min(u, v), b: Math.max(u, v), add };
  };
  const zK = zone(g.bk, g.kt, dH);
  const zF = zone(g.bf, g.ft, dH, 6, g.lock == null ? 6 : Math.abs(g.ft - g.lock) + 3);
  const zB = zone(g.bf, g.bk, dW), lid = g.T && g.T2 ? dW / 2 : dW;
  const center = [zK, zF, zB], side = [zK, zF, zone(g.rs, g.re, dH)];
  if (g.T) center.push(zone(g.kt, g.te, lid));
  if (g.T2) center.push(zone(g.ft, g.t2e, lid));

  // Язычки крышек тоже немного растут вместе с коробкой — иначе
  // на увеличенной коробке язычок остаётся узким. Рост ограничиваем
  // длиной самого участка: не двоим его и не схлопываем при уменьшении.
  const grow = (p, q, add) => {
    const len = Math.abs(q - p);
    if (!(len >= 4) || !Number.isFinite(add) || !add) return null;
    return zone(p, q, clamp(add, -(len - 2), len), 0, 0);
  };
  const far2 = (f, s) => s > 0 ? box(f).hi[i] : box(f).lo[i];
  const tongueFar = (lidG, own, s) => {
    if (!lidG) return null;
    const hd = hor(lidG.cs[0]);
    let best = null;
    for (const q of nb(lidG.f).filter(q => q.f !== own.f && q.h === hd)) {
      const v = far2(q.f, s);
      if (best == null || (s > 0 ? v > best : v < best)) best = v;
    }
    return best;
  };
  if (g.T2) {
    const tf = tongueFar(g.T2, g.F, -g.dir), z = tf == null ? null : grow(g.t2e, tf, lid * 0.5);
    if (z) center.push(z);
  }
  if (g.T) {
    const tf = tongueFar(g.T, g.K, g.dir), z = tf == null ? null : grow(g.te, tf, lid * 0.5);
    if (z) center.push(z);
  }
  if (g.low != null) {
    // Клапан двойного дна ложится вдоль L: растёт вместе с L, но не заходит на соседний
    const old = Math.abs(g.lowE - g.low), l0 = g.s1 - g.s0, l1 = l0 + dL;
    const room = Math.abs(g.wingE - g.low) + dW - Math.min(3, Math.abs(g.wingE - g.lowE));
    const add = Math.min((R.low ?? old / l0) * l1, l1 / 2 - 1, room) - old;
    side.push(zone(g.low, g.lowE, add), zone(g.lowE, g.wingE, dW - add, 0, 0));
  } else side.push(zB);
  const cross = list.flatMap(q => [zone(q.w0, q.w1, dL), zone(q.b.lo[j], q.out0, dW), zone(q.b.hi[j], q.out1, dW)]);
  if ([...center, ...side, ...cross].some(z => z.add < 0 && z.b - z.a + z.add < 1)) return { err: 'Размер слишком мал для этой заготовки.' };

  const part = (z, v) => z.b - z.a < 1e-6 ? +(v > z.a) : clamp((v - z.a) / (z.b - z.a), 0, 1);
  const map = (Z, r) => v => Z.reduce((s, z) => s + z.add * (part(z, v) - part(z, r)), v);
  const mc = map(center, g.bk), ms = map(side, g.bk), mx = map(cross, -1e9);

  const info = ents.map(e => {
    const n = e.p.length, a = e.p[j], z = e.p[n - 2 + j], mid = (a + z) / 2;
    const q = list.reduce((m, x) => Math.abs(mid - (x.w0 + x.w1) / 2) < Math.abs(mid - (m.w0 + m.w1) / 2) ? x : m);
    const band = v => v >= q.b.lo[j] - 0.3 && v <= q.w0 + 0.3 ? 1 : v >= q.w1 - 0.3 && v <= q.b.hi[j] + 0.3 ? 2 : 0;
    const seam = e.k !== 'm' && band(a) > 0 && band(a) === band(z);
    return {
      e, a, z, m: seam || (mid > q.b.lo[j] && mid < q.b.hi[j]) ? mc : ms,
      shared: seam && e.k === 'l' && e.t === 'cut' && Math.abs(a - z) < 0.1
    };
  });
  const ends = info.filter(q => !q.shared && q.e.k !== 'm').flatMap(({ e, a, z, m }) => [
    { c: a, v: e.p[i], m }, { c: z, v: e.p[e.p.length - 2 + i], m }
  ]);

  const out = info.map(({ e, a, m, shared }) => {
    const p = [...e.p];
    for (let n = 0; n < p.length; n += 2) { p[n + i] = m(e.p[n + i]); p[n + j] = mx(e.p[n + j]); }
    if (shared) { // общий рез крышки и боковины закрывает обе детали
      const lo = Math.min(e.p[i], e.p[i + 2]), hi = Math.max(e.p[i], e.p[i + 2]);
      const hits = ends.filter(q => Math.abs(q.c - a) < 0.2 && q.v > lo - 0.2 && q.v < hi + 0.2);
      const vals = hits.map(q => q.m(q.v));
      for (const v of [lo, hi]) if (!hits.some(q => Math.abs(q.v - v) < 0.2)) vals.push(mc(v));
      const up = e.p[i] < e.p[i + 2], x = Math.min(...vals), y = Math.max(...vals);
      p[i] = up ? x : y; p[i + 2] = up ? y : x;
    }
    return { ...e, p: p.map(v => rnd(v, 4)) };
  });
  // Замок спереди немного растёт с высотой стенки. Двигаем только точки
  // самих замковых панелей: координатная зона здесь задела бы и крышку
  // (у замка и крышки общая биговка и пересекающиеся диапазоны по оси).
  // Принадлежность точки замку определяем по исходным координатам,
  // а масштаб применяем вокруг биговки после основного ресайза.
  if (g.locks.length && dH) {
    const len0 = Math.abs(far2(g.locks[0].f, -g.dir) - g.lock);
    if (len0 >= 4) {
      const add = clamp(dH * 0.5, -(len0 - 2), len0), k = (len0 + add) / len0;
      const hingePost = mc(g.lock);
      const rings = g.locks.map(q => q.f.rings[0].pts);
      const onRing = (x, y) => rings.some(ring => {
        if (inRing(ring, x, -y)) return true;
        for (let n = 0; n < ring.length; n++) {
          const a = ring[n], b = ring[(n + 1) % ring.length];
          const vx = b[0] - a[0], vy = b[1] - a[1], wx = x - a[0], wy = -y - a[1];
          const L2 = vx * vx + vy * vy;
          if (L2 < 1e-9) continue;
          const t = clamp((wx * vx + wy * vy) / L2, 0, 1);
          if (Math.hypot(wx - t * vx, wy - t * vy) < 0.05) return true;
        }
        return false;
      });
      out.forEach((e, n) => {
        if (e.k === 'm') return;
        const src = info[n].e.p;
        for (let m = 0; m < e.p.length; m += 2) {
          if (!onRing(src[m], src[m + 1])) continue;
          if (i === 1) e.p[m + 1] = rnd(hingePost + (e.p[m + 1] - hingePost) * k, 4);
          else e.p[m] = rnd(hingePost + (e.p[m] - hingePost) * k, 4);
        }
      });
    }
  }

  const low = R.low ?? (g.low == null ? undefined : Math.abs(g.lowE - g.low) / (g.s1 - g.s0));
  return { ents: out, R: { ...R, [dim]: value, low } };
}