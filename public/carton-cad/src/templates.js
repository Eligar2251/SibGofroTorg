// Параметрические развёртки. Каждая биговка знает угол и очередь сгиба,
// поэтому 3D складывается прямо по этим линиям.
import { uid, corner, bbox, mapPts, clamp } from './geom.js';

class Builder {
  constructor() { this.e = []; this.x = 0; this.y = 0; }
  at(x, y) { this.x = x; this.y = y; return this; }
  to(x, y) {
    if (Math.hypot(x - this.x, y - this.y) > 1e-6) this.e.push({ id: uid(), k: 'l', t: 'cut', p: [this.x, this.y, x, y] });
    return this.at(x, y);
  }
  cu(a, b, c, d, x, y) {
    this.e.push({ id: uid(), k: 'c', t: 'cut', p: [this.x, this.y, a, b, c, d, x, y] });
    return this.at(x, y);
  }
  round(cx, cy, nx, ny, r) { // дойти до угла (cx,cy) и скруглить его в сторону (nx,ny)
    const q = corner(this.x, this.y, cx, cy, nx, ny, r);
    if (!q) return this.to(cx, cy);
    return this.to(q[0], q[1]).cu(q[2], q[3], q[4], q[5], q[6], q[7]);
  }
  fold(x1, y1, x2, y2, stage, o = {}) {
    if (Math.hypot(x2 - x1, y2 - y1) > 0.01) this.e.push({ id: uid(), k: 'l', t: 'crease', p: [x1, y1, x2, y2], angle: 90, stage, ...o });
    return this;
  }
  mark(x, y, o = {}) { this.e.push({ id: uid(), k: 'm', t: 'guide', p: [x, y], role: 'base', ...o }); return this; }
  mirrorY() {
    this.e.push(...this.e.map(e => ({ ...e, id: uid(), p: mapPts(e.p, (x, y) => [x, -y]) })));
    return this;
  }
  done() {
    const b = bbox(this.e);
    return this.e.map(e => ({ ...e, p: mapPts(e.p, (x, y) => [x - b.x, y - b.y]) }));
  }
}

function f0427({ L, W, H, d, adj, cal, cl }) {
  // Габаритная модель и привязка к двум образцам заказчика:
  // 150×120×60 → 417×405 мм и 400×350×140 (d=2) → 1130×993 мм.
  const wall = H + d + adj, base = W + d + adj, lid = base + d, body = L + 9 * d + 2 * adj;
  const hf = clamp((140 - H) / 80, 0, 1), tf = d / cal;
  const lockTrim = (3 * (60 + cal) + 2 * (120 + cal) - 417) * hf * tf;
  const endTrim = (150 + 240 + 16.5 * cal - 405) * hf * tf;
  const band = Math.max(20, wall - d - lockTrim);
  const total = 2 * H + 3.75 * d + 2 * adj - endTrim / 2;
  const k = Math.max(0.5, d / 2); // отступы замков в эталонном EPS заданы для d ≈ 2 мм
  const X1 = band, X2 = X1 + lid, X3 = X2 + wall, X4 = X3 + base, X5 = X4 + wall;
  const Y = body / 2, avail = total - 10.5 * k;
  const hE = Math.max(5, avail / 2 + 0.5 * k), hR = Math.max(5, avail - hE);
  const yW = Y + 3 * k, r1 = yW + hE, r2 = r1 + 4.5 * k, yR = r2 + hR, yT = yR + 3 * k, yA = Y + 1.5 * k;
  const b = new Builder();

  // Передний клапан крышки: округлые уши-замки
  const xe = X1 - 2 * k, R2 = 0.2 * xe, R1 = xe - R2, q = 0.5523;
  b.at(0, yA).cu(0, yA + q * R1, R1 - q * R1, yA + R1, R1, yA + R1)
    .cu(R1 + q * R2, yA + R1, xe, yA + R1 - R2 + q * R2, xe, yA + R1 - R2)
    .to(xe, Y - k).cu(xe, Y - 2.105 * k, xe + 0.895 * k, Y - 3 * k, X1, Y - 3 * k)
    .to(X1 + 2.5 * k, Y - 3 * k)
    .cu(X1 + 3.405 * k, Y - 3 * k, X1 + 4.198 * k, Y - 2.392 * k, X1 + 4.432 * k, Y - 1.518 * k);
  // Боковые крылья крышки
  const wh = 0.95 * H, yw = Y - 2 * k + wh, sx = X1 + 4.432 * k, ex = X2 - 2.932 * k, sy = Y - 1.518 * k;
  const taper = Math.min(0.268 * (yw - sy), (ex - sx) * 0.25), c1 = sx + taper, c2 = ex - taper;
  b.round(c1, yw, c2, yw, 32).round(c2, yw, ex, sy, 32).to(ex, sy)
    .cu(X2 - 2.646 * k, Y - 2.584 * k, X2 - 1.549 * k, Y - 3.218 * k, X2 - 0.482 * k, Y - 2.932 * k)
    .cu(X2 + 0.392 * k, Y - 2.698 * k, X2 + k, Y - 1.905 * k, X2 + k, Y - k);
  // Угловые клапаны задней и передней стенок
  const ear = Math.max(8, Math.min(H, base / 2 - 3 * k)), yE = Y + ear, ys = Y + Math.min(35.5, ear * 0.4);
  const c = Math.min(Math.max(3, 2.5 * k), ear * 0.3), sl = 0.0922 * Math.max(0, yE - ys - 0.9 * c), xr = X3 - 0.5 * k, xf = X4 + 0.5 * k;
  b.to(X2 + k, yE).to(xr - c - sl, yE).to(xr - 0.996 * c, ys + 0.913 * c)
    .cu(xr - 0.95 * c, ys + 0.396 * c, xr - 0.519 * c, ys, xr, ys);
  b.at(xf, ys).cu(xf + 0.519 * c, ys, xf + 0.95 * c, ys + 0.396 * c, xf + 0.996 * c, ys + 0.913 * c)
    .to(xf + c + sl, yE).to(X5, yE);
  // Двойная торцевая стенка с шипами
  const ins = Math.min(36, base * 0.17), sw = Math.min(35, base * 0.17), cc = Math.min(cl, sw * 0.2);
  const s = [[X3 + ins, X3 + ins + sw], [X4 - ins - sw, X4 - ins]];
  b.at(X3 + k, Y + 0.5 * k).to(xr, Y + 2 * k).to(xr, r1).to(X3 + 1.5 * k, r2).to(X3 + 1.5 * k, yR);
  for (const [u, v] of s) b.to(u + cc, yR).to(u + cc + 1, yT).to(v - cc - 1, yT).to(v - cc, yR);
  b.to(X4 - 1.5 * k, yR).to(X4 - 1.5 * k, r2).to(xf, r1).to(xf, Y + k).to(X4 - k, Y - 2 * k);
  // Прорези в дне под шипы
  for (const [u, v] of s) {
    b.at(u, Y + 4.5 * k).to(u, Y - k).to(v, Y - k).to(v, Y + 4.5 * k);
    b.at(u, yW).to(v, yW);
  }
  b.fold(X2 + k, yA, X3, yA, 1).fold(X4, Y, X5, Y, 1)
    .fold(xr, yW, s[0][0], yW, 2).fold(s[0][1], yW, s[1][0], yW, 2).fold(s[1][1], yW, xf, yW, 2)
    .fold(xr, r1, xf, r1, 3).fold(X3 + 1.5 * k, r2, X4 - 1.5 * k, r2, 3)
    .fold(0, yA, xe, yA, 4).fold(X1 + 4.232 * k, Y - 2 * k, X2 - 2.732 * k, Y - 2 * k, 4);
  b.mirrorY();
  b.at(0, -yA).to(0, yA).at(X5, -yE).to(X5, yE);
  b.fold(X3, -yA, X3, yA, 1).fold(X4, -Y, X4, Y, 1)
    .fold(X1, -(Y - 3 * k), X1, Y - 3 * k, 5)
    .fold(X2, -(Y - 2.732 * k), X2, Y - 2.732 * k, 6, { lid: true });
  return b.mark((X3 + X4) / 2, 0).done();
}

function f0201({ L, W, H, d, adj, glue, slot }) {
  const l = L + adj, w = W + adj, h = H + 2 * d + adj, g = glue, s = Math.max(3, 1.5 * d);
  const xs = [g, g + l, g + l + w, g + 2 * l + w + d, g + 2 * l + 2 * w + d];
  const yT = h / 2, yM = yT - d, yF = yT + w / 2, yG = yM - Math.min(slot, yM * 0.8);
  const b = new Builder();
  b.at(0, yG).to(g, yM);
  for (let i = 0; i < 4; i++) {
    const a = xs[i] + s / 2, c = xs[i + 1] - s / 2;
    b.to(a, yM).to(a, yF).to(c, yF).to(c, yM);
  }
  b.to(xs[4], yM).mirrorY();
  b.at(0, -yG).to(0, yG).at(xs[4], -yM).to(xs[4], yM);
  for (let i = 0; i < 4; i++) {
    b.fold(xs[i], -yM, xs[i], yM, 1);
    const y = i % 2 ? yM : yT, a = xs[i] + s / 2, c = xs[i + 1] - s / 2;
    b.fold(a, y, c, y, i % 2 ? 2 : 3).fold(a, -y, c, -y, i % 2 ? 4 : 5, { lid: true });
  }
  return b.mark(g + l / 2, 0, { stand: true }).done();
}

function tray(b, cx, cy, l, w, h, tab, d, role) {
  const a = l / 2, c = w / 2, x = a - d, t = Math.min(tab, c - 2);
  const X = v => cx + v, Y = v => cy + v;
  for (const i of [1, -1]) for (const j of [1, -1]) {
    b.at(X(i * x), Y(j * (c + h))).to(X(i * (x + t)), Y(j * (c + h * 0.9))).to(X(i * (x + t)), Y(j * (c + h * 0.12)))
      .to(X(i * x), Y(j * c)).to(X(i * a), Y(j * c)).to(X(i * (a + h)), Y(j * c));
    b.fold(X(i * x), Y(j * c), X(i * x), Y(j * (c + h)), 1);
  }
  for (const j of [1, -1]) {
    b.at(X(-x), Y(j * (c + h))).to(X(x), Y(j * (c + h))).at(X(j * (a + h)), Y(-c)).to(X(j * (a + h)), Y(c));
    b.fold(X(-x), Y(j * c), X(x), Y(j * c), 1).fold(X(j * a), Y(-c), X(j * a), Y(c), 2);
  }
  b.mark(cx, cy, { role, ...(role === 'lid' ? { stage: 3 } : {}) });
}

function f0300({ L, W, H, d, lidH, cl }) {
  const b = new Builder(), l = L + 2 * d, w = W;
  const ll = l + 4 * d + 2 * cl, lw = w + 2 * d + 2 * cl;
  tray(b, 0, 0, l, w, H, Math.max(12, H * 0.6), d, 'base');
  tray(b, 0, (w / 2 + H) + 25 + (lw / 2 + lidH), ll, lw, lidH, Math.max(12, lidH * 0.8), d, 'lid');
  return b.done();
}

function f0470({ L, W, H, d, slot }) {
  const t = Math.max(15, H * 0.5), X1 = t, X2 = X1 + W - d, X3 = X2 + H + 0.5, X4 = X3 + W, X5 = X4 + H;
  const Y = L / 2 + d, yw = Y - d - 0.5, ear = Math.max(8, Math.min(H * 0.95, W / 2 - 2)), yE = Y + ear, yH = Y + d + H;
  const sl = Math.min(slot, yw * 0.3), wh = Math.min(H * 0.8, 90), b = new Builder();
  b.at(0, yw * 0.5).round(0, yw, X1, yw, Math.min(t * 0.7, 25)).to(X1, yw).to(X1 + 2, yw)
    .round(X1 + 2 + wh * 0.15, yw + wh, X2 - 2, yw + wh, 15).round(X2 - 2 - wh * 0.15, yw + wh, X2 - 2, yw, 15).to(X2 - 2, yw)
    .to(X2, yw).to(X2, yE).to(X3 - 5, yE).to(X3, Y + ear * 0.3);
  b.at(X3, Y).to(X3, yH).to(X4, yH).to(X4, Y).at(X4, Y + ear * 0.3).to(X4 + 5, yE).to(X5, yE);
  b.at(X1, yw - sl).to(X1, yw);
  b.fold(X2, Y, X3, Y, 1).fold(X4, Y, X5, Y, 1).fold(X3, Y + d, X4, Y + d, 2).fold(X1 + 2, yw, X2 - 2, yw, 3);
  b.mirrorY();
  b.at(0, -yw * 0.5).to(0, yw * 0.5).at(X5, -yE).to(X5, yE);
  b.fold(X3, -Y, X3, Y, 1).fold(X4, -Y, X4, Y, 1).fold(X1, sl - yw, X1, yw - sl, 4).fold(X2, -yw, X2, yw, 5, { lid: true });
  return b.mark((X3 + X4) / 2, 0).done();
}

export const DEFAULTS = { L: 400, W: 350, H: 140, d: 4, adj: 0, cal: 2, cl: 0.8, glue: 35, slot: 10, lidH: 65 };
export const FIELDS = {
  L: ['Длина L', 30, 5000], W: ['Ширина W', 30, 5000], H: ['Высота H', 20, 3000], d: ['Толщина картона', 0.2, 12],
  adj: ['Поправка на материал', -10, 20], cal: ['Толщина образца 417×405', 0.5, 12], cl: ['Зазор', 0, 10],
  glue: ['Клеевой клапан', 12, 100], slot: ['Прорезь / срез', 0, 60], lidH: ['Высота крышки', 15, 1000]
};
export const STYLES = {
  '0427': { name: 'Самосборная с откидной крышкой', fn: f0427, extra: ['adj', 'cal', 'cl'], hint: 'По твоему EPS: уши-замки крышки, боковые крылья, двойные торцевые стенки с шипами и прорези в дне.' },
  '0201': { name: 'Четырёхклапанная', fn: f0201, extra: ['adj', 'glue', 'slot'], hint: 'Все клапаны длиной W/2. Биговка внутренних клапанов смещена на толщину картона.' },
  '0300': { name: 'Крышка-дно', fn: f0300, extra: ['lidH', 'cl'], hint: 'Две детали. Угловые уши на биговках, крышка рассчитана с учётом двух слоёв картона и зазора.' },
  '0470': { name: 'С откидной крышкой (упрощённая)', fn: f0470, extra: ['slot'], hint: 'Упрощённая схема, не точная копия каталога: крышка с язычком и щелевыми замками, угловые клапаны под склейку.' }
};
export const build = P => STYLES[P.style].fn({ ...DEFAULTS, ...P });
