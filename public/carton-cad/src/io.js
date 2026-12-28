// Импорт EPS, экспорт SVG и DXF
import { uid, rnd, flat, bbox, mapPts } from './geom.js';

const MM = 25.4 / 72;

function readOps(body, t) {
  const out = [];
  let st = [], cur = null, start = null;
  const seg = (k, p) => { if (k === 'c' || Math.hypot(p[2] - p[0], p[3] - p[1]) > 1e-4) out.push({ id: uid(), k, t, p }); };
  const close = () => { if (cur && start) { seg('l', [...cur, ...start]); cur = start; } };
  for (const raw of body.split(/\r\n|\r|\n/)) {
    for (const w of raw.split('%')[0].trim().split(/\s+/)) {
      if (!w) continue;
      if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(w)) { st.push(Number(w) * MM); continue; }
      const a = (n) => st.slice(-n), n = st.length;
      if (/^(m|mo|moveto)$/.test(w) && n >= 2) { cur = start = a(2); }
      else if (/^(l|L|li|lineto)$/.test(w) && n >= 2 && cur) { const p = a(2); seg('l', [...cur, ...p]); cur = p; }
      else if (/^(c|C|cv|curveto)$/.test(w) && n >= 6 && cur) { const p = a(6); seg('c', [...cur, ...p]); cur = p.slice(4); }
      else if (/^[vV]$/.test(w) && n >= 4 && cur) { const p = a(4); seg('c', [...cur, ...cur, ...p]); cur = p.slice(2); }
      else if (/^[yY]$/.test(w) && n >= 4 && cur) { const p = a(4); seg('c', [...cur, ...p, p[2], p[3]]); cur = p.slice(2); }
      else if (/^(s|b|f|h|cp|closepath)$/.test(w)) close();
      st = [];
    }
  }
  return out;
}

export function parseEps(text) {
  const re = /%AI5_BeginLayer[\s\S]*?\(([^)]+)\)\s*Ln\s([\s\S]*?)%AI5_EndLayer/g, names = [];
  let ents = [], m, cut = 0, note = '';
  while ((m = re.exec(text))) {
    const n = m[1].trim().toUpperCase(); names.push(n);
    const t = /^(R|CUT.*|РЕЗ.*|НОЖ.*)$/.test(n) ? 'cut' : /^(B|CREASE.*|SCORE.*|БИГ.*)$/.test(n) ? 'crease' : null;
    if (!t) continue;
    const e = readOps(m[2], t); if (t === 'cut') cut += e.length;
    ents.push(...e);
  }
  if (!cut) {
    if (names.length) throw new Error('Не найден слой реза R. Слои в файле: ' + names.join(', '));
    ents = readOps(text.slice(Math.max(0, text.indexOf('%%EndPageSetup'))), 'cut');
    if (!ents.length) throw new Error('В EPS нет читаемых векторных линий. Экспортируй файл со слоями R и B.');
    note = 'Слои R/B не найдены: все линии загружены как рез. Выдели сгибы и переведи их в биговку.';
  }
  const b = bbox(ents);
  return { note, ents: ents.map(e => ({ ...e, p: mapPts(e.p, (x, y) => [x - b.x, b.y + b.h - y]) })) };
}

// Стыкующиеся линии объединяются в один путь
function paths(ents) {
  const out = [];
  let d = '', x = null, y = null;
  for (const e of ents) {
    const p = e.p.map(v => rnd(v));
    if (p[0] !== x || p[1] !== y) { if (d) out.push(d); d = `M${p[0]} ${p[1]}`; }
    d += e.k === 'c' ? ` C${p.slice(2).join(' ')}` : ` L${p[2]} ${p[3]}`;
    x = p[p.length - 2]; y = p[p.length - 1];
  }
  if (d) out.push(d);
  return out.map(s => `<path d="${s}"/>`).join('');
}

export function toSvg(ents, w, h, sheet) {
  const L = t => paths(ents.filter(e => e.t === t && e.k !== 'm'));
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${rnd(w)}mm" height="${rnd(h)}mm" viewBox="0 0 ${rnd(w)} ${rnd(h)}" fill="none">` +
    (sheet ? `<rect id="SHEET" width="${rnd(w)}" height="${rnd(h)}" stroke="#8a94a3" stroke-width="0.5"/>` : '') +
    `<g id="CUT" stroke="#e23b3b" stroke-width="0.25">${L('cut')}</g><g id="CREASE" stroke="#2674d9" stroke-width="0.25" stroke-dasharray="3 1.8">${L('crease')}</g></svg>`;
}

export function toDxf(ents, h, sheet) {
  const o = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1009', '9', '$INSUNITS', '70', '4', '0', 'ENDSEC', '0', 'SECTION', '2', 'ENTITIES'];
  const line = (a, b, c, d, l, col) => o.push('0', 'LINE', '8', l, '62', col, '10', rnd(a, 4), '20', rnd(h - b, 4), '30', 0, '11', rnd(c, 4), '21', rnd(h - d, 4), '31', 0);
  if (sheet) { const { w } = sheet; line(0, 0, w, 0, 'SHEET', 8); line(w, 0, w, h, 'SHEET', 8); line(w, h, 0, h, 'SHEET', 8); line(0, h, 0, 0, 'SHEET', 8); }
  for (const e of ents) {
    if (e.k === 'm' || e.t === 'guide') continue;
    const l = e.t === 'cut' ? 'CUT' : 'CREASE', col = e.t === 'cut' ? 1 : 5;
    if (e.k === 'l') { line(...e.p, l, col); continue; }
    o.push('0', 'POLYLINE', '8', l, '62', col, '66', 1, '70', 0, '10', 0, '20', 0, '30', 0);
    for (const [x, y] of flat(e)) o.push('0', 'VERTEX', '8', l, '10', rnd(x, 4), '20', rnd(h - y, 4), '30', 0);
    o.push('0', 'SEQEND', '8', l);
  }
  o.push('0', 'ENDSEC', '0', 'EOF');
  return o.join('\r\n') + '\r\n';
}

export function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type })), a = document.createElement('a');
  a.href = url; a.download = name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}
