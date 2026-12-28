// Общая основа 2D-полей: масштаб, сдвиг, сетка, линейки, жесты
import { clamp, rnd } from './geom.js';

const RUL = 22;

export class CanvasView {
  constructor(cv, h) {
    this.cv = cv; this.h = h; this.s = 0.5; this.ox = 40; this.oy = 40; this.w = 0; this.hg = 0; this.space = false;
    this.ctx = cv.getContext('2d');
    new ResizeObserver(() => {
      const r = cv.getBoundingClientRect(); if (!r.width) return;
      const first = !this.w; this.w = r.width; this.hg = r.height;
      this.k = Math.min(2, devicePixelRatio || 1); cv.width = r.width * this.k; cv.height = r.height * this.k;
      if (first || this.pending) this.fit(this.pending || h.box());
      this.redraw();
    }).observe(cv);
    this.input();
  }
  world(e) {
    const r = this.cv.getBoundingClientRect();
    return [(e.clientX - r.left - this.ox) / this.s, (e.clientY - r.top - this.oy) / this.s];
  }
  px(x, y) { return [x * this.s + this.ox, y * this.s + this.oy]; }
  fit(b) {
    if (!this.w || !this.cv.getBoundingClientRect().width) { this.pending = b; return; }
    this.pending = null;
    const w = Math.max(b.w, 50), h = Math.max(b.h, 50);
    this.s = clamp(Math.min((this.w - RUL - 60) / w, (this.hg - RUL - 70) / h), 0.02, 60);
    this.ox = (this.w + RUL - w * this.s) / 2 - b.x * this.s;
    this.oy = (this.hg + RUL - h * this.s) / 2 - b.y * this.s;
    this.redraw();
  }
  zoomAt(x, y, k) {
    const s = clamp(this.s * k, 0.02, 60); k = s / this.s;
    this.ox = x - (x - this.ox) * k; this.oy = y - (y - this.oy) * k; this.s = s; this.redraw();
  }
  input() {
    const cv = this.cv, P = new Map();
    let mode = null, moved = 0, btn = 0;
    cv.addEventListener('contextmenu', e => e.preventDefault());
    cv.addEventListener('wheel', e => {
      e.preventDefault();
      const r = cv.getBoundingClientRect(); this.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0014));
    }, { passive: false });
    cv.addEventListener('pointerdown', e => {
      cv.focus({ preventScroll: true }); cv.setPointerCapture(e.pointerId); P.set(e.pointerId, [e.clientX, e.clientY]); moved = 0; btn = e.button;
      if (P.size === 2) { if (mode === 'tool') this.h.cancel(); mode = 'pinch'; return; }
      if (e.button || this.space) { mode = 'pan'; return; }
      mode = 'tool'; this.h.down(this.world(e), e);
    });
    cv.addEventListener('pointermove', e => {
      const o = P.get(e.pointerId);
      if (o && mode === 'pan') {
        const dx = e.clientX - o[0], dy = e.clientY - o[1]; moved += Math.abs(dx) + Math.abs(dy);
        this.ox += dx; this.oy += dy; this.redraw();
      } else if (o && mode === 'pinch' && P.size === 2) {
        const q = [...P.entries()].find(([k]) => k !== e.pointerId)[1], r = cv.getBoundingClientRect();
        const a = Math.hypot(o[0] - q[0], o[1] - q[1]), b = Math.hypot(e.clientX - q[0], e.clientY - q[1]);
        this.ox += (e.clientX - o[0]) / 2; this.oy += (e.clientY - o[1]) / 2;
        this.zoomAt((e.clientX + q[0]) / 2 - r.left, (e.clientY + q[1]) / 2 - r.top, b / Math.max(1, a));
      } else if (!mode || mode === 'tool') this.h.move(this.world(e), e);
      if (o) P.set(e.pointerId, [e.clientX, e.clientY]);
    });
    const end = (e, ok) => {
      if (!P.delete(e.pointerId)) return;
      if (mode === 'tool') ok ? this.h.up(this.world(e), e) : this.h.cancel();
      else if (mode === 'pan' && btn === 2 && moved < 5) this.h.alt?.();
      if (!P.size) mode = null;
    };
    cv.addEventListener('pointerup', e => end(e, true));
    cv.addEventListener('pointercancel', e => end(e, false));
    cv.addEventListener('dblclick', e => this.h.dbl?.(this.world(e), e));
  }
  redraw() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.paint(); }); }
  steps() {
    const all = [1, 5, 10, 50, 100, 500, 1000, 5000], i = Math.max(0, all.findIndex(v => v * this.s >= 9));
    return [all[i], all.find(v => v * this.s >= 55) || 5000];
  }
  lines(step, color) {
    const c = this.ctx, x0 = Math.floor(-this.ox / this.s / step), x1 = Math.ceil((this.w - this.ox) / this.s / step);
    const y0 = Math.floor(-this.oy / this.s / step), y1 = Math.ceil((this.hg - this.oy) / this.s / step);
    c.beginPath(); c.strokeStyle = color; c.lineWidth = 1;
    for (let i = x0; i <= x1; i++) { const x = Math.round(i * step * this.s + this.ox) + 0.5; c.moveTo(x, 0); c.lineTo(x, this.hg); }
    for (let i = y0; i <= y1; i++) { const y = Math.round(i * step * this.s + this.oy) + 0.5; c.moveTo(0, y); c.lineTo(this.w, y); }
    c.stroke();
  }
  paint() {
    const c = this.ctx; if (!this.w) return;
    c.setTransform(this.k, 0, 0, this.k, 0, 0); c.fillStyle = '#0f1115'; c.fillRect(0, 0, this.w, this.hg);
    const [a, b] = this.steps(); this.lines(a, 'rgba(255,255,255,.035)'); this.lines(b, 'rgba(255,255,255,.07)');
    c.save(); this.h.draw(c); c.restore();
    // Линейки
    c.fillStyle = '#171a1f'; c.fillRect(0, 0, this.w, RUL); c.fillRect(0, 0, RUL, this.hg);
    c.strokeStyle = '#2f333a'; c.lineWidth = 1; c.beginPath(); c.moveTo(0, RUL + 0.5); c.lineTo(this.w, RUL + 0.5); c.moveTo(RUL + 0.5, 0); c.lineTo(RUL + 0.5, this.hg);
    c.fillStyle = '#9aa3b2'; c.font = '11px Arial'; c.textAlign = 'left'; c.textBaseline = 'middle';
    for (let i = Math.floor((RUL - this.ox) / this.s / b); i * b * this.s + this.ox < this.w; i++) {
      const x = i * b * this.s + this.ox; if (x < RUL) continue; c.moveTo(x, 12); c.lineTo(x, RUL); c.fillText(rnd(i * b), x + 3, 10);
    }
    for (let i = Math.floor((RUL - this.oy) / this.s / b); i * b * this.s + this.oy < this.hg; i++) {
      const y = i * b * this.s + this.oy; if (y < RUL) continue; c.moveTo(12, y); c.lineTo(RUL, y);
      c.save(); c.translate(10, y + 3); c.rotate(Math.PI / 2); c.fillText(rnd(i * b), 0, 0); c.restore();
    }
    c.stroke(); c.fillStyle = '#171a1f'; c.fillRect(0, 0, RUL, RUL);
  }
  label(x, y, text, color = '#dbe4ef') { // экранные координаты
    const c = this.ctx; c.font = 'bold 12px Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
    const w = c.measureText(text).width + 10;
    c.fillStyle = 'rgba(15,17,21,.92)'; c.fillRect(x - w / 2, y - 9, w, 18); c.fillStyle = color; c.fillText(text, x, y);
  }
}
