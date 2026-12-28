// Базовая 2D-геометрия. Единицы — миллиметры, ось Y направлена вниз (как на экране).
// Сущность: {id, k:'l'|'c'|'m', t:'cut'|'crease'|'guide', p:[x,y,...]}
// l — отрезок, c — кубическая кривая Безье, m — метка дна.
export const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
export const rnd = (n, d = 3) => { const k = 10 ** d; return Math.round(n * k) / k || 0; };
export const uid = () => Math.random().toString(36).slice(2, 10);
export const fmt = n => String(rnd(n, 2)).replace('.', ',');

export function bez(p, t) {
  const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p[0] + b * p[2] + c * p[4] + d * p[6], a * p[1] + b * p[3] + c * p[5] + d * p[7]];
}

export function flat(e) {
  const p = e.p;
  if (e.k === 'm') return [[p[0], p[1]]];
  if (e.k !== 'c') return [[p[0], p[1]], [p[2], p[3]]];
  let len = 0;
  for (let i = 2; i < 8; i += 2) len += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1]);
  const n = clamp(Math.ceil(1.6 * Math.sqrt(len)), 5, 60), out = [];
  for (let i = 0; i <= n; i++) out.push(bez(p, i / n));
  return out;
}

export function bbox(ents) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const e of ents) {
    if (e.k === 'm') continue;
    for (const [x, y] of flat(e)) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  if (x0 === Infinity) return { x: 0, y: 0, w: 0, h: 0, empty: true };
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// Габарит готовой заготовки: без вспомогательных линий
export const solidBox = ents => bbox(ents.filter(e => e.t !== 'guide'));

export function mapPts(p, fn) {
  const out = [];
  for (let i = 0; i < p.length; i += 2) { const q = fn(p[i], p[i + 1]); out.push(q[0], q[1]); }
  return out;
}

export function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? clamp(((px - ax) * dx + (py - ay) * dy) / l, 0, 1) : 0;
  return { t, d: Math.hypot(px - ax - t * dx, py - ay - t * dy) };
}

export function segInt(a, b, c, d) {
  const rx = b[0] - a[0], ry = b[1] - a[1], sx = d[0] - c[0], sy = d[1] - c[1];
  const den = rx * sy - ry * sx;
  if (Math.abs(den) < 1e-9) return null;
  const qx = c[0] - a[0], qy = c[1] - a[1];
  const t = (qx * sy - qy * sx) / den, u = (qx * ry - qy * rx) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return { t, u, x: a[0] + t * rx, y: a[1] + t * ry };
}

export function entDist(e, x, y) {
  const f = flat(e);
  if (e.k === 'm') return { d: Math.hypot(x - f[0][0], y - f[0][1]), t: 0 };
  let best = { d: Infinity, t: 0 };
  const n = f.length - 1;
  for (let i = 0; i < n; i++) {
    const r = segDist(x, y, f[i][0], f[i][1], f[i + 1][0], f[i + 1][1]);
    if (r.d < best.d) best = { d: r.d, t: (i + r.t) / n };
  }
  return best;
}

export function subBez(p, t0, t1) {
  const split = (q, t) => {
    const L = (a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    const P = [[q[0], q[1]], [q[2], q[3]], [q[4], q[5]], [q[6], q[7]]];
    const a = L(P[0], P[1]), b = L(P[1], P[2]), c = L(P[2], P[3]), d = L(a, b), e = L(b, c), f = L(d, e);
    return [[...P[0], ...a, ...d, ...f], [...f, ...e, ...c, ...P[3]]];
  };
  const right = t0 > 0 ? split(p, t0)[1] : p;
  return t1 < 1 ? split(right, (t1 - t0) / (1 - t0))[0] : right;
}

export function subEnt(e, t0, t1) {
  if (e.k === 'c') return subBez(e.p, t0, t1);
  const [a, b, c, d] = e.p;
  return [a + (c - a) * t0, b + (d - b) * t0, a + (c - a) * t1, b + (d - b) * t1];
}

// Скругление угла C между направлениями на A и B; возвращает 8 чисел кривой Безье
export function corner(ax, ay, cx, cy, bx, by, r) {
  const la = Math.hypot(ax - cx, ay - cy), lb = Math.hypot(bx - cx, by - cy);
  if (la < 1e-6 || lb < 1e-6) return null;
  const v1 = [(ax - cx) / la, (ay - cy) / la], v2 = [(bx - cx) / lb, (by - cy) / lb];
  const phi = Math.acos(clamp(v1[0] * v2[0] + v1[1] * v2[1], -1, 1));
  if (phi < 0.02 || phi > Math.PI - 0.02) return null;
  const t = Math.min(r / Math.tan(phi / 2), la * 0.98, lb * 0.49), rr = t * Math.tan(phi / 2);
  const h = 4 / 3 * Math.tan((Math.PI - phi) / 4) * rr, k = t - h;
  return [cx + v1[0] * t, cy + v1[1] * t, cx + v1[0] * k, cy + v1[1] * k, cx + v2[0] * k, cy + v2[1] * k, cx + v2[0] * t, cy + v2[1] * t];
}

// Дуга окружности набором кривых (не более 90° каждая)
export function arcCurves(cx, cy, r, a0, a1) {
  const n = Math.max(1, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 2) - 1e-9)), s = (a1 - a0) / n, k = 4 / 3 * Math.tan(s / 4) * r, out = [];
  for (let i = 0; i < n; i++) {
    const a = a0 + s * i, b = a + s, ca = Math.cos(a), sa = Math.sin(a), cb = Math.cos(b), sb = Math.sin(b);
    out.push([cx + r * ca, cy + r * sa, cx + r * ca - k * sa, cy + r * sa + k * ca, cx + r * cb + k * sb, cy + r * sb - k * cb, cx + r * cb, cy + r * sb]);
  }
  return out;
}

export function arc3(a, b, m) { // начало, конец, точка на дуге
  const d = 2 * (a[0] * (b[1] - m[1]) + b[0] * (m[1] - a[1]) + m[0] * (a[1] - b[1]));
  if (Math.abs(d) < 1e-6) return null;
  const A = a[0] ** 2 + a[1] ** 2, Bq = b[0] ** 2 + b[1] ** 2, C = m[0] ** 2 + m[1] ** 2;
  const cx = (A * (b[1] - m[1]) + Bq * (m[1] - a[1]) + C * (a[1] - b[1])) / d;
  const cy = (A * (m[0] - b[0]) + Bq * (a[0] - m[0]) + C * (b[0] - a[0])) / d;
  const ang = q => Math.atan2(q[1] - cy, q[0] - cx), T = Math.PI * 2, norm = x => ((x % T) + T) % T;
  const s = ang(a), e = norm(ang(b) - s), k = norm(ang(m) - s);
  return arcCurves(cx, cy, Math.hypot(a[0] - cx, a[1] - cy), s, k <= e ? s + e : s + e - T);
}

export function inRing(ring, x, y) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
