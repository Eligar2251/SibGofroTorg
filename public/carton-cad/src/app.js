import { uid, clamp, rnd, fmt, solidBox, mapPts } from './geom.js';
import { STYLES, FIELDS, DEFAULTS, build } from './templates.js';
import { analyze, tris } from './fold.js';
import { View3D } from './view3d.js';
import { parseEps, toSvg, toDxf, download } from './io.js';
import { Draft, HINTS } from './draft.js';
import { Sheet, pack, placed } from './sheet.js';
import { detect, resize, cleanR, KINDS } from './resize.js';
import { prepare } from './wrap.js';

let zonesOpen = false;
const DIMS = [['L', 'Длина L'], ['W', 'Ширина W'], ['H', 'Высота H']];
function sizeHtml(c) {
  if (!c.R) return `<div class="row">${act('detect', 'Определить размеры')}</div><p>После этого можно будет менять L, W и H коробки.</p>`;
  let h = `<h2 style="margin-top:16px">Новый размер коробки</h2><div class="grid">${DIMS.map(([k, n]) => field(n + ', мм', 'R.' + k, c.R[k], 'min="5"')).join('')}</div><p>Чертёж и 3D изменятся сразу. Толщина картона на развёртку не влияет.</p><div class="row">${act('zones', zonesOpen ? 'Скрыть зоны' : 'Настроить зоны', zonesOpen ? 'on' : '')}${act('detect', 'Определить заново')}</div>`;
  if (!zonesOpen) return h;
  h += `<p>Если размеры исходной коробки определились неточно, впиши настоящие. Чертёж при этом не изменится.</p><div class="grid" style="margin-top:8px">${DIMS.map(([k]) => field('Сейчас ' + k + ', мм', 'N.' + k, c.R[k], 'min="1"')).join('')}</div>`;
  if (c.R.box) return h + '<p>Конструкция распознана, зоны назначены автоматически.</p>';
  for (const [ax, title] of [['X', 'Зоны слева направо'], ['Y', 'Зоны сверху вниз']]) {
    h += `<p><b>${title}</b></p><div class="grid">${c.R[ax].map((z, i) => `<label class="f">${i + 1}: ${fmt(z.b - z.a)} мм<select data-key="Z.${ax}.${i}">${KINDS.map(([k, n]) => `<option value="${k}" ${k === z.k ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`).join('')}</div>`;
  }
  return h;
}

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const TOOLS = [['select', 'Выбор', 'V'], ['line', 'Линия', 'L'], ['rect', 'Прямоугольник', 'B'], ['circle', 'Окружность', 'C'], ['arc', 'Дуга', 'A'], ['fillet', 'Скругление', 'F'], ['trim', 'Обрезка', 'T'], ['split', 'Разрыв', 'X'], ['measure', 'Размер', 'M'], ['base', 'Дно', 'D']];
const TYPES = [['cut', 'Рез'], ['crease', 'Биговка'], ['guide', 'Вспомогательная']];

function make(style) {
  if (style === 'blank') return { id: uid(), name: 'Новый чертёж', ents: [], d: 3, P: null };
  const P = { ...DEFAULTS, style };
  return { id: uid(), name: 'FEFCO ' + style, ents: build(P), d: P.d, P };
}
const first = make('blank');
let S = { designs: [first], cur: first.id, sheet: { w: 1600, h: 1200, m: 10, gap: 5 }, items: [] };
let mode = 'draft', undo = [], redo = [], clip = [], split = innerWidth > 1250;
const view = { T: 1, open: 50, lines: true };

const cur = () => S.designs.find(d => d.id === S.cur);
const cache = new WeakMap();
function data(ents) { // всё производное от чертежа: панели, контур, габарит
  let o = cache.get(ents);
  if (o) return o;
  const box = solidBox(ents); let an;
  try { an = analyze(ents); } catch (e) { an = { faces: [], parts: [], waste: [], outline: [], area: 0, warnings: ['Не удалось разобрать контур: ' + e.message] }; }
  const fill = new Path2D(), cut = new Path2D(), crease = new Path2D();
  for (const f of an.faces) for (const r of f.rings) { r.pts.forEach((p, i) => i ? fill.lineTo(p[0], -p[1]) : fill.moveTo(p[0], -p[1])); fill.closePath(); }
  for (const e of ents) if (e.k !== 'm' && e.t !== 'guide') { const q = e.t === 'cut' ? cut : crease, p = e.p; q.moveTo(p[0], p[1]); e.k === 'c' ? q.bezierCurveTo(...p.slice(2)) : q.lineTo(p[2], p[3]); }
  let inner = null;
  if (an.parts[0]) { const A = ([a, b, c]) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])), t = tris(an.parts[0].root); if (t.length) { const q = t.reduce((a, b) => A(b) > A(a) ? b : a); inner = [(q[0][0] + q[1][0] + q[2][0]) / 3, -(q[0][1] + q[1][1] + q[2][1]) / 3]; } }
  o = { an, box, outline: an.outline, inner, path: { fill, cut, crease } };
  cache.set(ents, o); return o;
}

let toastT;
function say(t) { const e = $('toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('on'), 3800); }
const coord = t => { $('coord').textContent = t; };

function commit(patch) { undo.push(S); if (undo.length > 150) undo.shift(); redo = []; S = { ...S, ...patch }; changed(); }
const patchCur = p => commit({ designs: S.designs.map(d => d.id === S.cur ? { ...d, ...p } : d) });
function step(a, b) { if (!a.length) return; b.push(S); const id = S.cur; S = a.pop(); changed(); if (S.cur !== id) refit(); }
function changed() { draft.clean(); sheet.clean(); show3(); render(); }
function refit() { draft.v.fit(solidBox(cur().ents)); show3(true); }

const draft = new Draft($('cad'), {
  ents: () => cur().ents, shape: () => data(cur().ents).path.fill, say, coord, sel: () => render(), tool: () => render(),
  commit: ents => patchCur({ ents, edited: true })
});
const sheet = new Sheet($('sheet'), {
  state: () => S, coord, sel: () => render(), commit: items => commit({ items }),
  info: did => { const d = S.designs.find(x => x.id === did); return { ...data(d.ents), name: d.name }; }
});
const v3 = new View3D($('v3'), say);

function show3(fit) {
  if (mode === 'sheet') return;
  const d = cur(), { an } = data(d.ents), b = v3.show(an, { ...view, d: d.d });
  if (fit) v3.fit(b);
  const z = b.hi.map((v, i) => v - b.lo[i]);
  $('info3').textContent = b.empty ? 'Нарисуй замкнутый контур реза — здесь появится модель' : `Габарит модели сейчас: ${fmt(z[0])} × ${fmt(z[1])} × ${fmt(z[2])} мм`;
}

// ——— Интерфейс ———
const field = (label, key, val, o = '') => `<label class="f">${label}<input type="number" step="any" data-key="${key}" value="${val === '' ? '' : rnd(val, 3)}" ${o}></label>`;
const act = (a, t, c = '', o = '') => `<button class="btn ${c}" data-act="${a}" ${o}>${t}</button>`;
const kv = (a, b) => `<div class="kv"><span>${a}</span><b>${b}</b></div>`;

function leftHtml() {
  const c = cur();
  let h = `<section><h2>Заготовки</h2><div class="list">` + S.designs.map(d => {
    const b = data(d.ents).box;
    return `<div class="item ${d.id === S.cur ? 'on' : ''}"><button data-act="pick" data-id="${esc(d.id)}">${esc(d.name)}<small>${fmt(b.w)} × ${fmt(b.h)} мм</small></button><button data-act="put" data-id="${esc(d.id)}" title="Положить на лист">На лист</button></div>`;
  }).join('') + `</div><p>Новая заготовка — пустой чертёж. Развёртки по FEFCO бери из панели сайта ниже (штанцы из базы EPS).</p><div class="row">${act('new', 'Создать пустую')}${act('copyd', 'Копия')}${act('deld', 'Удалить', '', S.designs.length < 2 ? 'disabled' : '')}</div></section>`;
  if (mode === 'sheet') {
    h += `<section><h2>Лист</h2><div class="grid">${field('Ширина, мм', 's.w', S.sheet.w)}${field('Высота, мм', 's.h', S.sheet.h)}${field('Поля, мм', 's.m', S.sheet.m)}${field('Зазор, мм', 's.gap', S.sheet.gap)}</div><div class="row">${act('fill', 'Заполнить лист')}${act('clear', 'Очистить', '', S.items.length ? '' : 'disabled')}</div><p>«Заполнить» заменяет раскладку: ставит выбранную заготовку максимальным числом по габаритам, с поворотом на 90°.</p></section>`;
  } else {
    h += `<section><h2>Параметры</h2><div class="grid"><label class="f wide">Название<input type="text" data-key="name" maxlength="60" value="${esc(c.name)}"></label>`;
    if (c.P) {
      const T = STYLES[c.P.style];
      h += ['L', 'W', 'H', 'd', ...T.extra].map(k => field(FIELDS[k][0], 'P.' + k, c.P[k], `min="${FIELDS[k][1]}" max="${FIELDS[k][2]}"`)).join('') + `</div><p>L × W × H — внутренние размеры, мм.</p>`;
      if (c.edited) h += `<p class="warn">Чертёж изменён вручную. Новые размеры применятся после перестроения, ручные правки при этом заменятся.</p><div class="row">${act('rebuild', 'Перестроить по размерам')}</div>`;
      h += `<p>${T.hint}</p>`;
    } else h += field('Толщина картона, мм', 'd', c.d) + '</div>' + sizeHtml(c);
    h += '</section>';
  }
  return h + siteSectionHtml();
}

function rightHtml() {
  const c = cur(), D = data(c.ents), b = D.box;
  if (mode === 'sheet') {
    const L = S.items.filter(i => sheet.sel.has(i.id)), used = S.items.reduce((s, i) => s + data(S.designs.find(d => d.id === i.did).ents).an.area, 0);
    let h = `<section><h2>Раскладка</h2>${kv('Заготовок', S.items.length)}${kv('Площадь листа', fmt(S.sheet.w * S.sheet.h / 1e6) + ' м²')}${sheet.bad.size ? `<p class="warn">Проверь раскладку: ${sheet.bad.size} шт. — ${[...new Set(sheet.bad.values())].join(', ')}.</p>` : S.items.length ? kv('Использовано', fmt(used / (S.sheet.w * S.sheet.h) * 100) + '%') + '<p class="ok">Пересечений нет, всё в пределах полей.</p>' : '<p>Нажми «На лист» у заготовки слева.</p>'}</section>`;
    if (L.length === 1) { const i = L[0], d = sheet.dim(i); h += `<section><h2>${esc(sheet.api.info(i.did).name)}</h2><div class="grid">${field('X, мм', 'i.x', i.x)}${field('Y, мм', 'i.y', i.y)}</div>${kv('Габарит', `${fmt(d.w)} × ${fmt(d.h)}`)}${kv('Поворот', i.r * 90 + '°')}</section>`; }
    return sitePriceHtml() + h + `<section><h2>Управление</h2><div class="keys"><b>R</b><span>повернуть на 90°</span><b>Shift+клик</b><span>выбрать несколько</span><b>Стрелки</b><span>сдвиг 1 мм, с Shift 10 мм</span><b>Alt</b><span>тянуть без привязки</span><b>Ctrl+D</b><span>дублировать</span></div></section>`;
  }
  const L = draft.chosen(), lines = L.filter(e => e.k !== 'm');
  if (L.length) {
    let h = `<section><h2>${L.length === 1 ? (L[0].k === 'm' ? 'Метка 3D' : L[0].k === 'c' ? 'Кривая' : 'Линия') : 'Выбрано: ' + L.length}</h2>`;
    if (lines.length) h += `<div class="row" style="margin:0 0 10px">${TYPES.map(([k, n]) => act('type', n, lines.every(e => e.t === k) ? 'on' : '', `data-id="${k}"`)).join('')}</div>`;
    if (L.length === 1 && L[0].k === 'l') { const p = L[0].p; h += `<div class="grid">${['X1', 'Y1', 'X2', 'Y2'].map((n, i) => field(n, 'e.' + i, p[i])).join('')}<div class="wide">${field('Длина, мм', 'len', Math.hypot(p[2] - p[0], p[3] - p[1]))}</div></div>`; }
    h += `<div class="row">${act('ccw', '⟲ 90°')}${act('cw', '⟳ 90°')}${act('mx', 'Отразить ↔')}${act('my', 'Отразить ↕')}${act('dup', 'Дублировать')}${act('del', 'Удалить')}</div></section>`;
    if (lines.length && lines.every(e => e.t === 'crease')) {
      const same = (k, z) => lines.every(e => (e[k] ?? z) === (lines[0][k] ?? z)) ? lines[0][k] ?? z : '', lid = same('lid', 'auto');
      h += `<section><h2>Сгиб в 3D</h2><div class="grid">${field('Угол, °', 'c.angle', same('angle', 90), 'min="-180" max="180"')}${field('Очередь', 'c.stage', same('stage', ''), 'min="1" max="20" placeholder="авто"')}<label class="f wide">Открывается ползунком «Крышка»<select data-key="c.lid"><option value="auto" ${lid === 'auto' ? 'selected' : ''}>Авто</option><option value="1" ${lid === true ? 'selected' : ''}>Да</option><option value="0" ${lid === false ? 'selected' : ''}>Нет</option></select></label></div><p>Отрицательный угол сгибает панель в другую сторону.</p></section>`;
    }
    return h;
  }
  return `<section><h2>Заготовка</h2><div class="grid">${field('Габарит X, мм', 'g.w', b.w, b.w ? '' : 'disabled')}${field('Габарит Y, мм', 'g.h', b.h, b.h ? '' : 'disabled')}</div><p>Правка габарита растягивает весь чертёж по этой оси, включая замки.</p>${kv('Площадь', fmt(D.an.area / 1e6) + ' м²')}${kv('Панелей', D.an.faces.length)}${kv('Отдельных деталей', D.an.parts.length)}${D.an.warnings.map(w => `<p class="warn">${esc(w)}</p>`).join('')}${D.an.faces.length && !D.an.warnings.length ? '<p class="ok">Контур замкнут, биговки соединены.</p>' : ''}</section>
  <section><h2>Клавиши</h2><div class="keys"><b>Ctrl+Z / Y</b><span>отменить / вернуть</span><b>Ctrl+C / V</b><span>копировать / вставить</span><b>R</b><span>повернуть на 90°</span><b>Delete</b><span>удалить</span><b>Стрелки</b><span>сдвиг 1 мм, с Shift 10 мм</span><b>Пробел</b><span>двигать поле</span><b>Колесо</b><span>масштаб</span></div></section>`;
}

function barHtml() {
  const ur = act('undo', 'Отменить', '', undo.length ? '' : 'disabled') + act('redo', 'Вернуть', '', redo.length ? '' : 'disabled'), sep = '<span class="sep"></span>';
  if (mode === '3d') return ur + `<span style="color:var(--mut)">Мышь — вращение, правая кнопка — сдвиг, колесо — масштаб</span>`;
  if (mode === 'sheet') { const o = sheet.sel.size ? '' : 'disabled'; return act('ccw', '⟲ 90°', '', o) + act('cw', '⟳ 90°', '', o) + act('dup', 'Дублировать', '', o) + act('del', 'Удалить', '', o) + sep + `<label><input type="checkbox" data-key="ssnap" ${sheet.snapOn ? 'checked' : ''}>Привязка</label>` + sep + ur + act('fit', 'Вписать'); }
  const t = draft.tool;
  return TOOLS.map(([k, n, q]) => act('tool', n, k === t ? 'on' : '', `data-id="${k}" title="Клавиша ${q}" aria-pressed="${k === t}"`)).join('') + sep +
    `<label>Тип<select data-key="type">${TYPES.map(([k, n]) => `<option value="${k}" ${k === draft.type ? 'selected' : ''}>${n}</option>`).join('')}</select></label>` +
    (t === 'fillet' ? `<label>Радиус<input type="number" data-key="radius" min="0.5" step="any" value="${draft.radius}"></label>` : '') +
    (['line', 'rect', 'circle', 'arc', 'measure'].includes(t) ? `<label>Точно<input type="text" id="exact" data-key="exact" placeholder="Enter — ввод" autocomplete="off"></label>` : '') +
    `<label>Сетка<select data-key="grid">${[0.1, 0.5, 1, 5, 10].map(g => `<option value="${g}" ${g === draft.grid ? 'selected' : ''}>${fmt(g)} мм</option>`).join('')}</select></label><label><input type="checkbox" data-key="snap" ${draft.snapOn ? 'checked' : ''}>Привязка</label>` + sep + ur + act('fit', 'Вписать') + act('split', '3D рядом', split ? 'on' : '');
}

let queued = false, pressed = false, waiting = false;
// Пока кнопка мыши нажата, панели не пересоздаются — иначе теряется клик
document.addEventListener('pointerdown', e => { pressed = !!e.target.closest('button,canvas'); }, true);
for (const n of ['pointerup', 'pointercancel']) document.addEventListener(n, () => {
  pressed = false;
  if (waiting) setTimeout(() => { if (waiting && !pressed) { waiting = false; render(); } }, 30);
}, true);
function render() { // отложено, чтобы Tab успел перевести фокус в следующее поле
  if (queued) return; queued = true;
  setTimeout(() => {
    queued = false;
    if (pressed) { waiting = true; return; }
    const a = document.activeElement, key = a?.dataset?.key, dirty = key && a.tagName === 'INPUT' && a.type !== 'checkbox' && a.value !== a.defaultValue ? a.value : null, openDs = new Set([...document.querySelectorAll('details[data-d]')].filter(d => d.open).map(d => d.dataset.d));
    document.body.dataset.mode = mode; document.body.classList.toggle('split', split);
    document.querySelectorAll('.tabs button').forEach(b => { b.classList.toggle('on', b.dataset.mode === mode); b.setAttribute('aria-pressed', b.dataset.mode === mode); });
    $('left').innerHTML = leftHtml(); $('right').innerHTML = rightHtml(); $('bar').innerHTML = barHtml();
    openDs.forEach(k => { const el = document.querySelector(`details[data-d="${k}"]`); if (el) el.open = true; });
    $('hint').textContent = mode === 'draft' ? HINTS[draft.tool] : mode === 'sheet' ? 'Тяни заготовку мышью. Правая кнопка или пробел — сдвиг поля, колесо — масштаб.' : 'Модель свёрнута по биговкам текущего чертежа.';
    if (key) { const n = document.querySelector(`[data-key="${key}"]`); if (n) { if (dirty !== null) n.value = dirty; n.focus({ preventScroll: true }); if (n.tagName === 'INPUT' && n.type !== 'checkbox' && dirty === null) n.select(); } }
  }, 0);
}

function setMode(m) { stop(); mode = m; draft.esc(); document.body.dataset.mode = m; render(); requestAnimationFrame(() => { show3(true); if (m === 'sheet') { sheet.clean(); sheet.v.redraw(); } else draft.v.redraw(); }); }

function onChange(el) {
  const k = el.dataset.key; if (!k || k === 'exact') return;
  const c = cur(), n = parseFloat(String(el.value).replace(',', '.')), ok = Number.isFinite(n);
  if (k === 'siteQuery') { site.query = el.value; render(); return; }
  if (k === 'siteProdQuery') { site.prodQuery = el.value; render(); return; }
  if (k === 'siteFefco') { site.fefco = el.value; return; }
  if (k === 'siteWork') { site.work = el.value; render(); return; }
  if (k === 'siteFormat') { siteApplyFormat(el.value); render(); return; }
  if (k === 'siteSheetName' || k === 'siteSheetBoard' || k === 'siteSheetW' || k === 'siteSheetL' || k === 'siteSheetPrice') {
    site.sheetDraft[({ siteSheetName: 'name', siteSheetBoard: 'boardName', siteSheetW: 'w', siteSheetL: 'l', siteSheetPrice: 'price' })[k]] = el.value;
    return;
  }
  if (k === 'type') { draft.type = el.value; return; }
  if (k === 'grid') { draft.grid = n; return; }
  if (k === 'snap') { draft.snapOn = el.checked; return; }
  if (k === 'ssnap') { sheet.snapOn = el.checked; return; }
  if (k === 'name') { patchCur({ name: el.value.trim() || 'Без названия' }); return; }
  if (k === 'c.lid') { draft.apply(e => { const o = { ...e }; if (el.value === 'auto') delete o.lid; else o.lid = el.value === '1'; return o; }); return; }
  if (k === 'c.stage' && !ok) { draft.apply(e => { const o = { ...e }; delete o.stage; return o; }); return; }
  if (k.startsWith('Z.')) {
    const [, ax, i] = k.split('.');
    patchCur({ R: { ...c.R, [ax]: c.R[ax].map((z, j) => j === +i ? { ...z, k: el.value } : z) } });
    return;
  }
  if (!ok) { say('Введи число'); el.value = el.defaultValue; return; }
  if (k.startsWith('N.')) { patchCur({ R: { ...c.R, [k.slice(2)]: clamp(n, 1, 10000) } }); return; }
  if (k.startsWith('R.')) {
    const r = resize(c.ents, c.R, k.slice(2), clamp(n, 5, 10000));
    if (r.err) { say(r.err); el.value = el.defaultValue; return; }
    patchCur({ ents: r.ents, R: r.R, edited: true }); refit();
    return;
  }
  if (k === 'radius') draft.radius = Math.max(0.5, n);
  else if (k === 'd') patchCur({ d: clamp(n, 0.2, 12) });
  else if (k.startsWith('P.')) {
    const f = k.slice(2), v = clamp(n, FIELDS[f][1], FIELDS[f][2]), P = { ...c.P, [f]: v };
    if (v !== n) say(`${FIELDS[f][0]}: допустимо от ${FIELDS[f][1]} до ${FIELDS[f][2]} мм`);
    if (c.edited) patchCur({ P, d: P.d }); else { patchCur({ P, d: P.d, ents: build(P) }); refit(); }
  } else if (k.startsWith('s.')) {
    const f = k.slice(2), v = f === 'm' || f === 'gap' ? clamp(n, 0, 200) : clamp(n, 50, 10000); commit({ sheet: { ...S.sheet, [f]: v } }); if (f === 'w' || f === 'h') sheet.v.fit({ x: 0, y: 0, ...S.sheet });
  } else if (k.startsWith('i.')) sheet.apply(i => ({ ...i, [k.slice(2)]: n }));
  else if (k.startsWith('e.')) draft.apply(e => { const p = [...e.p]; p[+k.slice(2)] = n; return { ...e, p }; });
  else if (k === 'len') { if (n > 0) draft.apply(e => { const [x, y, X, Y] = e.p, l = Math.hypot(X - x, Y - y) || 1; return { ...e, p: [x, y, x + (X - x) / l * n, y + (Y - y) / l * n].map(v => rnd(v, 4)) }; }); }
  else if (k === 'c.angle') draft.apply(e => ({ ...e, angle: clamp(n, -180, 180) }));
  else if (k === 'c.stage') draft.apply(e => ({ ...e, stage: clamp(Math.round(n), 1, 20) }));
  else if (k.startsWith('g.') && n > 0) { const b = solidBox(c.ents), w = k === 'g.w', q = n / (w ? b.w : b.h); if (Math.abs(q - 1) < 1e-6) return; patchCur({ edited: true, ents: c.ents.map(e => ({ ...e, p: mapPts(e.p, (x, y) => w ? [b.x + (x - b.x) * q, y] : [x, b.y + (y - b.y) * q]) })) }); draft.v.fit(solidBox(cur().ents)); }
}

let anim = 0;
function stop() { cancelAnimationFrame(anim); anim = 0; $('play').textContent = 'Показать сборку'; }
function setT(t) { view.T = t; $('T').value = t * 100; $('oT').textContent = Math.round(t * 100) + '%'; show3(); }
function play() {
  if (anim) { stop(); return; }
  setT(0); v3.fit(v3.show(data(cur().ents).an, { ...view, d: cur().d })); $('play').textContent = 'Стоп'; let t0 = 0;
  const tick = t => { t0 ||= t; const q = Math.min(1, (t - t0) / 6500); setT(q); if (q < 1) anim = requestAnimationFrame(tick); else { stop(); show3(true); } };
  anim = requestAnimationFrame(tick);
}

function exportAs(kind) {
  const file = s => s.replace(/[\\/:*?"<>|\s]+/g, '_'); let ents, w, h, name;
  if (mode === 'sheet') {
    if (!S.items.length) { say('На листе пока нет заготовок'); return; }
    ents = S.items.flatMap(i => { const e = S.designs.find(d => d.id === i.did).ents; return placed(e, i, data(e).box); }); ({ w, h } = S.sheet); name = `raskladka_${w}x${h}`;
    if (sheet.bad.size) say('Файл сохранён, но в раскладке есть пересечения или выход за поля');
  } else {
    const c = cur(), b = data(c.ents).box; if (b.empty) { say('Чертёж пуст'); return; }
    ents = placed(c.ents, { x: 0, y: 0, r: 0 }, b); w = b.w; h = b.h; name = file(c.name);
  }
  const sh = mode === 'sheet' ? { w } : null;
  kind === 'svg' ? download(name + '.svg', toSvg(ents, w, h, sh), 'image/svg+xml') : download(name + '.dxf', toDxf(ents, h, sh), 'application/dxf');
}

const inSheet = () => mode === 'sheet';
const ACT = {
  undo: () => step(undo, redo), redo: () => step(redo, undo), svg: () => exportAs('svg'), dxf: () => exportAs('dxf'), play,
  save: () => download('cartonlab.json', JSON.stringify({ app: 'cartonlab', v: 1, ...S }), 'application/json'),
  fit: () => inSheet() ? sheet.v.fit({ x: 0, y: 0, ...S.sheet }) : draft.v.fit(solidBox(cur().ents)), fit3: () => show3(true),
  split: () => { split = !split; render(); requestAnimationFrame(() => requestAnimationFrame(() => show3(true))); },
  tool: id => { draft.setTool(id); render(); },
  pick: id => { stop(); if (id !== S.cur) { draft.sel.clear(); draft.setTool('select'); S = { ...S, cur: id }; refit(); } render(); },
  new: () => { addDesign(make('blank')); setMode('draft'); draft.setTool('line'); },
  copyd: () => addDesign({ ...cur(), id: uid(), name: (cur().name + ' копия').slice(0, 60) }),
  deld: () => { if (S.designs.length < 2) return; const id = S.cur, l = S.designs.filter(d => d.id !== id); commit({ designs: l, cur: l[0].id, items: S.items.filter(i => i.did !== id) }); refit(); },
  rebuild: () => { const c = cur(); patchCur({ ents: build(c.P), d: c.P.d, edited: false }); refit(); },
  put: id => {
    if (data(S.designs.find(d => d.id === id).ents).box.empty) { say('Чертёж пуст — размещать нечего'); return; }
    const { out, ...i } = sheet.place(id); sheet.sel = new Set([i.id]); commit({ items: [...S.items, i] });
    if (!inSheet()) setMode('sheet'); if (out) say('Свободного места по габаритам нет — заготовка положена рядом с листом');
  },
  fill: () => { const c = cur(), b = data(c.ents).box; if (b.empty) { say('Чертёж пуст'); return; } const p = pack(b.w, b.h, S.sheet); if (!p.length) { say('Заготовка не помещается на этот лист'); return; } sheet.sel.clear(); commit({ items: p.map(q => ({ id: uid(), did: c.id, r: q.r, x: rnd(q.x), y: rnd(q.y) })) }); say(`Размещено: ${p.length} шт.`); },
  clear: () => commit({ items: [] }),
  zones: () => { zonesOpen = !zonesOpen; render(); },
  detect: () => {
    const c = cur(), q = prepare(c.ents, data(c.ents).an), ents = q ? q.ents : c.ents, d = q?.d || c.d;
    const R = detect(ents, data(ents).an, d);
    if (R.err) say(R.err);
    if (q || !R.err) patchCur({ ents, d, R: R.err ? null : R });
  },
  cw: () => inSheet() ? sheet.turn(1) : draft.turn('cw'), ccw: () => inSheet() ? sheet.turn(3) : draft.turn('ccw'), mx: () => draft.turn('mx'), my: () => draft.turn('my'),
  del: () => inSheet() ? sheet.remove() : draft.remove(),
  dup: () => {
    if (!inSheet()) { draft.paste(draft.chosen()); return; }
    const add = []; const old = S;
    for (const i of S.items.filter(q => sheet.sel.has(q.id))) { const { out, ...n } = sheet.place(i.did, i.r); add.push(n); S = { ...S, items: [...S.items, n] }; }
    const items = S.items; S = old; if (add.length) { sheet.sel = new Set(add.map(i => i.id)); commit({ items }); }
  },
  type: id => draft.apply(e => e.k === 'm' ? e : { ...e, t: id }),
  siteReload: () => loadSiteData(true),
  siteOpen: id => siteOpenDie(id, false).catch(e => say(e.message)),
  sitePlace: id => siteOpenDie(id, true).catch(e => say(e.message)),
  siteSave: () => siteSave().catch(e => say('Сохранение на сайт не удалось: ' + e.message)),
  siteAddSheet: () => siteAddSheet().catch(e => say('Не удалось добавить лист в базу: ' + e.message))
};
function addDesign(d) { draft.sel.clear(); commit({ designs: [...S.designs, d], cur: d.id }); refit(); }

document.addEventListener('click', e => {
  const m = e.target.closest('.tabs [data-mode]'); if (m) { setMode(m.dataset.mode); return; }
  const b = e.target.closest('[data-act]'); if (b && !b.disabled) ACT[b.dataset.act](b.dataset.id);
});
document.addEventListener('change', e => onChange(e.target));
$('T').addEventListener('input', e => { stop(); setT(e.target.value / 100); });
$('O').addEventListener('input', e => { view.open = +e.target.value; $('oO').textContent = view.open + '°'; show3(); });
$('lines').addEventListener('change', e => { view.lines = e.target.checked; show3(); });

document.addEventListener('keydown', e => {
  const t = e.target, typing = /^(INPUT|SELECT|TEXTAREA)$/.test(t.tagName) && !/^(range|checkbox|file)$/.test(t.type);
  if (typing) {
    if (t.id === 'exact' && e.key === 'Enter') { if (draft.exact(t.value)) { t.value = ''; t.defaultValue = ''; } e.preventDefault(); }
    else if (t.id === 'exact' && e.key === 'Escape') { t.value = ''; $('cad').focus(); draft.esc(); render(); }
    else if (e.key === 'Enter' && t.tagName === 'INPUT') t.blur();
    return;
  }
  const ctrl = e.ctrlKey || e.metaKey, c = e.code, V = inSheet() ? sheet : draft; let done = true;
  if (ctrl && c === 'KeyZ') e.shiftKey ? ACT.redo() : ACT.undo();
  else if (ctrl && c === 'KeyY') ACT.redo();
  else if (ctrl && c === 'KeyS') ACT.save();
  else if (mode === '3d') done = false;
  else if (ctrl && c === 'KeyD') ACT.dup();
  else if (ctrl && c === 'KeyA') V.select((inSheet() ? S.items : cur().ents).map(i => i.id));
  else if (ctrl && c === 'KeyC' && !inSheet()) { clip = draft.chosen(); if (clip.length) say(`Скопировано: ${clip.length}`); }
  else if (ctrl && c === 'KeyV') inSheet() ? ACT.dup() : draft.paste(clip);
  else if (ctrl) done = false;
  else if (c === 'Delete' || c === 'Backspace') ACT.del();
  else if (c === 'Escape') { inSheet() ? sheet.select([]) : draft.esc(); render(); }
  else if (c === 'KeyR') e.shiftKey ? ACT.ccw() : ACT.cw();
  else if (c === 'Space' && t.tagName !== 'BUTTON') V.v.space = true;
  else if (c.startsWith('Arrow') && t.type !== 'range') { const k = e.shiftKey ? 10 : 1; V.nudge({ ArrowLeft: -k, ArrowRight: k }[c] || 0, { ArrowUp: -k, ArrowDown: k }[c] || 0); }
  else if (!inSheet() && /^[0-9-]$/.test(e.key) && $('exact')) { $('exact').focus(); done = false; }
  else { const q = !inSheet() && !e.altKey && TOOLS.find(x => 'Key' + x[2] === c); if (q) ACT.tool(q[0]); else done = false; }
  if (done) e.preventDefault();
});
document.addEventListener('keyup', e => { if (e.code === 'Space') draft.v.space = sheet.v.space = false; });

async function importEps(f) {
  try {
    const r = parseEps(await f.text());
    const q = prepare(r.ents, data(r.ents).an), ents = q ? q.ents : r.ents, d = q?.d || cur().d;
    const R = detect(ents, data(ents).an, d);
    addDesign({ id: uid(), name: f.name.replace(/\.\w+$/, '').slice(0, 60), ents, d, P: null, R: R.err ? null : R }); setMode('draft');
    say(r.note || R.err || `Размер по биговкам: ${fmt(R.L)} × ${fmt(R.W)} × ${fmt(R.H)} мм. Новый можно задать слева.`);
  } catch (e) { say(e.message); }
}
async function openProject(f) {
  try {
    const j = JSON.parse(await f.text()), N = Number.isFinite, size = { l: 4, c: 8, m: 2 };
    if (j.app !== 'cartonlab' || !Array.isArray(j.designs) || !j.designs.length) throw 0;
    const designs = j.designs.map(d => ({ id: String(d.id), name: String(d.name).slice(0, 60), d: clamp(+d.d || 3, 0.2, 12), edited: !!d.edited, R: cleanR(d.R), P: d.P && STYLES[d.P.style] ? { ...DEFAULTS, ...Object.fromEntries(Object.entries(d.P).filter(([k, v]) => FIELDS[k] && N(v))), style: d.P.style } : null,
      ents: d.ents.filter(e => size[e.k] === e.p?.length && e.p.every(N) && ['cut', 'crease', 'guide'].includes(e.t)).map(e => ({ ...e, id: uid() })) }));
    const ids = new Set(designs.map(d => d.id)), q = j.sheet || {}, z = (v, d, a, b) => N(v) ? clamp(v, a, b) : d;
    draft.sel.clear(); sheet.sel.clear();
    commit({ designs, cur: ids.has(j.cur) ? j.cur : designs[0].id, sheet: { w: z(q.w, 1600, 50, 10000), h: z(q.h, 1200, 50, 10000), m: z(q.m, 10, 0, 200), gap: z(q.gap, 5, 0, 200) },
      items: (j.items || []).filter(i => ids.has(i.did) && N(i.x) && N(i.y) && [0, 1, 2, 3].includes(i.r)).map(i => ({ id: uid(), did: i.did, x: i.x, y: i.y, r: i.r })) });
    refit(); sheet.v.fit({ x: 0, y: 0, ...S.sheet }); say('Проект открыт');
  } catch { say('Это не файл проекта CartonLab или он повреждён'); }
}
for (const [id, fn] of [['eps', importEps], ['open', openProject]]) $(id).addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) fn(f); });

// ── Сайт внутри CAD: штанцы, листы картона, цены и сохранение ──
// Всё перечисленное живёт прямо в редакторе (панель «Сайт» слева и цена
// в панели справа): сохранённые штанцы сайта открываются чертежом и
// кладутся на лист, лист картона выбирается из базы сайта с ценой,
// текущий чертёж сохраняется обратно в базу. Данные — теми же API
// админки (same-origin, кука сессии); вне админки панель покажет ошибку,
// сам CAD при этом работает как раньше.
const site = { dies: [], formats: [], products: [], loaded: false, loading: false, error: '', query: '', prodQuery: '', fefco: '', work: '', productIds: new Set(), formatId: '', sheetDraft: { name: '', boardName: '', w: '', l: '', price: '' }, sheetSaving: false };
const siteParams = new URLSearchParams(location.search);

async function siteFetch(path, opts = {}) {
  const r = await fetch(path, { credentials: 'same-origin', ...opts });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw new Error((body && body.error) || `Сайт ответил ${r.status}`);
  return body || {};
}
function siteFormat() { return site.formats.find(f => f.id === site.formatId) || null; }
function siteWorkOf(design = cur()) {
  const w = design?.siteWork;
  if (Number.isFinite(w) && w > 0) return w;
  const n = parseFloat(String(site.work).replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : 0;
}
function siteApplyFormat(id) {
  site.formatId = id;
  const f = siteFormat();
  if (!f) return;
  commit({ sheet: { ...S.sheet, w: f.w, h: f.l } });
  sheet.v.fit({ x: 0, y: 0, ...S.sheet });
}
// Путь чертежа базы (M/L/C/Z) → сущности CAD — так же, как parseEps при
// прямом импорте EPS: кривые остаются кривыми Безье, команды Z замыкают
// подпуть, отдельные подпути НЕ соединяются отрезком между собой.
function drawingToEnts(drawing, scale = 1) {
  const ents = [];
  (drawing.lines || []).forEach((line, li) => {
    const role = drawing.styles?.[line.s]?.role || 'skip';
    if (role === 'skip') return;
    const t = role === 'crease' ? 'crease' : 'cut';
    let cur = null, start = null, seq = 0;
    const seg = (k, q) => { if (k === 'c' || Math.hypot(q[2] - q[0], q[3] - q[1]) > 1e-4) ents.push({ id: uid(), k, t, p: q.map(v => v * scale) }); };
    for (const m of String(line.d).matchAll(/([MLCZ])([^MLCZ]*)/g)) {
      const cmd = m[1], n = m[2].trim() ? m[2].trim().split(/\s+/).map(Number) : [];
      if (cmd === 'M') { cur = start = [n[0], n[1]]; }
      else if (cmd === 'L' && cur && n.length >= 2) { seg('l', [...cur, n[0], n[1]]); cur = [n[0], n[1]]; }
      else if (cmd === 'C' && cur && n.length >= 6) { seg('c', [...cur, ...n.slice(0, 6)]); cur = [n[4], n[5]]; }
      else if (cmd === 'Z' && cur && start) { seg('l', [...cur, ...start]); cur = start; }
      seq++;
    }
  });
  if (!ents.length) return ents;
  if (Array.isArray(drawing.creaseMeta) && drawing.creaseMeta.length) {
    const segKey = (x1, y1, x2, y2) => {
      const a = [rnd(x1), rnd(y1)], b = [rnd(x2), rnd(y2)];
      const [p, q] = (a[0] < b[0] || (a[0] === b[0] && a[1] <= b[1])) ? [a, b] : [b, a];
      return p.join(',') + '|' + q.join(',');
    };
    const byKey = new Map(drawing.creaseMeta.map(m => [segKey(m.x1 * scale, m.y1 * scale, m.x2 * scale, m.y2 * scale), m]));
    for (const e of ents) {
      if (e.t !== 'crease' || e.k !== 'l') continue;
      const m = byKey.get(segKey(e.p[0], e.p[1], e.p[2], e.p[3]));
      if (!m) continue;
      if (typeof m.angle === 'number') e.angle = m.angle;
      if (typeof m.stage === 'number') e.stage = m.stage;
      if (typeof m.lid === 'boolean') e.lid = m.lid;
    }
  }
  const b = solidBox(ents);
  return (!b.empty && (b.x || b.y)) ? ents.map(e => ({ ...e, p: mapPts(e.p, (x, y) => [x - b.x, y - b.y]) })) : ents;
}
// Как importEps при прямом импорте файла: prepare() ставит дно и углы
// сгибов, detect() определяет размеры L×W×H по биговкам.
function sitePrepareEnts(ents) {
  const q = prepare(ents, data(ents).an), fin = q ? q.ents : ents, d = q?.d || 3;
  const R = detect(fin, data(fin).an, d);
  return { ents: fin, d, R: R.err ? null : R };
}
// Сущности CAD → чертёж базы сайта (guide и метки не переносятся).
function entsToDrawing(ents) {
  const styles = [], idx = {}, lines = [], creaseMeta = [];
  const roleStyle = {
    cut: { color: '#e23b3b', spot: '', width: 0.25, dash: [], fill: false, role: 'cut' },
    crease: { color: '#2674d9', spot: '', width: 0.25, dash: [3, 1.8], fill: false, role: 'crease' },
  };
  for (const e of ents) {
    if (e.k === 'm' || e.t === 'guide') continue;
    const role = e.t === 'cut' ? 'cut' : e.t === 'crease' ? 'crease' : null;
    if (!role) continue;
    const q = e.p;
    if (e.k !== 'c' && Math.hypot(q[2] - q[0], q[3] - q[1]) < 1e-9) continue;
    let si = idx[role];
    if (si === undefined) { si = styles.length; idx[role] = si; styles.push({ ...roleStyle[role] }); }
    // Формат базы: без пробела перед L/C, иначе серверный parseDieDrawing
    // отклоняет чертёж целиком.
    lines.push({ s: si, d: e.k === 'c' ? `M${rnd(q[0])} ${rnd(q[1])}C${q.slice(2, 8).map(rnd).join(' ')}` : `M${rnd(q[0])} ${rnd(q[1])}L${rnd(q[2])} ${rnd(q[3])}` });
    // Ручные угол/очередь/крышку биговки храним рядом с чертежом,
    // иначе сохранение на сайт их теряло.
    if (role === 'crease' && e.k === 'l' && (typeof e.angle === 'number' || typeof e.stage === 'number' || typeof e.lid === 'boolean')) {
      creaseMeta.push({
        x1: rnd(q[0]), y1: rnd(q[1]), x2: rnd(q[2]), y2: rnd(q[3]),
        ...(typeof e.angle === 'number' ? { angle: e.angle } : {}),
        ...(typeof e.stage === 'number' ? { stage: e.stage } : {}),
        ...(typeof e.lid === 'boolean' ? { lid: e.lid } : {})
      });
    }
  }
  return { version: 1, styles, lines, ...(creaseMeta.length ? { creaseMeta } : {}) };
}
async function loadSiteData(force) {
  if (site.loading) return;
  site.loading = true;
  try {
    const [diesBody, calcBody] = await Promise.all([siteFetch('/api/admin/eps-dies'), siteFetch('/api/admin/carton-calc')]);
    site.dies = diesBody.dies || [];
    site.formats = calcBody.database?.formats || [];
    if (!site.formats.some(f => f.id === site.formatId)) site.formatId = site.formats[0]?.id || '';
    try { const pb = await siteFetch('/api/admin/products?limit=5000'); site.products = pb.products || []; } catch { site.products = []; }
    site.loaded = true; site.error = '';
    const productId = siteParams.get('product');
    if (productId && !force) {
      const own = site.dies.find(d => (d.summary?.productIds || []).includes(productId));
      if (own) await siteOpenDie(own.id, true);
    }
    const dieId = siteParams.get('die');
    if (dieId && !force) await siteOpenDie(dieId, siteParams.get('mode') === 'sheet').catch(e => say(e.message));
  } catch (e) {
    site.error = 'Не удалось загрузить базу сайта: ' + (e.message || 'ошибка') + '. Откройте CAD из админки под своей учётной записью.';
  } finally { site.loading = false; render(); }
}
async function siteOpenDie(id, toSheet) {
  if (!site.loaded) await loadSiteData();
  const body = await siteFetch(`/api/admin/eps-dies/${id}`);
  const die = body.die;
  const rawEnts = drawingToEnts(die.drawing, Number(die.scale) || 1);
  if (!rawEnts.length) throw new Error('У этого штанца нет линий реза и биговки');
  const prep = sitePrepareEnts(rawEnts), ents = prep.ents;
  let design = S.designs.find(d => d.siteDieId === die.id);
  if (!design) {
    design = { id: uid(), name: die.name.slice(0, 60), ents, d: prep.d, P: null, R: prep.R, siteDieId: die.id, siteWork: die.summary?.work || 0, siteFefco: die.summary?.fefco || '' };
    addDesign(design);
  } else { S = { ...S, cur: design.id, designs: S.designs.map(d => d.id === design.id ? { ...d, ents, d: prep.d, R: prep.R, name: die.name.slice(0, 60), siteWork: die.summary?.work || 0, siteFefco: die.summary?.fefco || '' } : d) }; refit(); }
  const savedOpen = Number(die.drawing?.viewOpen);
  if (Number.isFinite(savedOpen)) {
    view.open = clamp(savedOpen, 0, 120);
    const slider = $('O'), out = $('oO');
    if (slider) slider.value = String(view.open);
    if (out) out.textContent = view.open + '°';
  }
  site.fefco = die.summary?.fefco || '';
  site.work = die.summary?.work ? String(die.summary.work) : '';
  site.productIds = new Set(die.summary?.productIds || []);
  if (toSheet) {
    if (data(design.ents).box.empty) throw new Error('У штанца пустой контур — на лист класть нечего');
    const { out, ...item } = sheet.place(design.id);
    sheet.sel = new Set([item.id]);
    commit({ items: [...S.items, item] });
    setMode('sheet');
    if (out) say('Свободного места по габаритам нет — заготовка положена рядом с листом');
  } else { setMode('draft'); refit(); }
  say(`Штанц с сайта: ${die.name}`);
}
// После сохранения на сайте: товары есть — пишем реестр FEFCO (PUT сам
// выгружает штанцформы в калькулятор), товаров нет — штанцформу в калькулятор.
async function siteSyncAssignment(die) {
  const fefco = die.summary?.fefco || '', ids = die.summary?.productIds || [];
  const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (ids.length) {
    const { registry } = await siteFetch('/api/admin/box-die-registry');
    const entries = (registry.entries || []).map(e => ({ ...e }));
    for (const pid of ids) {
      const p = site.products.find(x => x.id === pid);
      const ix = entries.findIndex(e => e.target === 'product' && e.targetId === pid);
      const ex = ix >= 0 ? entries[ix] : null;
      const marker = `Развёртка: ${die.name}`;
      const note = !ex?.note ? marker : ex.note.includes(marker) ? ex.note : `${ex.note} · ${marker}`.slice(0, 200);
      const entry = { id: ex?.id || uid(), target: 'product', targetId: pid, title: p?.name || ex?.title || die.name, lengthMm: ex?.lengthMm || 0, widthMm: ex?.widthMm || 0, heightMm: ex?.heightMm || 0, fefco: fefco || ex?.fefco || '', dieA: Math.round(die.w), dieB: Math.round(die.h), note };
      if (ix >= 0) entries[ix] = entry; else entries.push(entry);
    }
    await siteFetch('/api/admin/box-die-registry', json('PUT', { registry: { version: 1, entries } }));
    try {
      const calc = await siteFetch('/api/admin/carton-calc');
      const db = calc.database, kept = (db.dies || []).filter(d => d.id !== `cad-${die.id}`);
      if (kept.length !== (db.dies || []).length) await siteFetch('/api/admin/carton-calc', json('PUT', { database: { ...db, dies: kept } }));
    } catch { /* дублирование в калькуляторе не критично */ }
    return;
  }
  try {
    const { registry } = await siteFetch('/api/admin/box-die-registry');
    const marker = `Развёртка: ${die.name}`;
    const kept = (registry.entries || []).filter(e => !(e.target === 'product' && String(e.note || '').includes(marker)));
    if (kept.length !== (registry.entries || []).length) await siteFetch('/api/admin/box-die-registry', json('PUT', { registry: { ...registry, entries: kept } }));
  } catch { /* реестр догонит следующее сохранение */ }
  const calc = await siteFetch('/api/admin/carton-calc');
  const db = calc.database || { dies: [], formats: [] };
  const cartonDie = { id: `cad-${die.id}`, name: (fefco ? `FEFCO ${fefco} · ` : '') + die.name, a: Math.round(die.w), b: Math.round(die.h), note: [`Развёртка ${Math.round(die.w)}×${Math.round(die.h)} мм`, fefco ? `FEFCO ${fefco}` : '', `eps:${die.id}`].filter(Boolean).join(' · ').slice(0, 240), ...(fefco ? { fefco } : {}), epsDieId: die.id };
  const dies = [...(db.dies || []).filter(d => d.id !== cartonDie.id), cartonDie];
  await siteFetch('/api/admin/carton-calc', json('PUT', { database: { ...db, dies } }));
}
async function siteSave() {
  const c = cur();
  if (!c) return;
  const drawing = entsToDrawing(c.ents);
  drawing.viewOpen = clamp(view.open, 0, 120);
  if (!drawing.lines.some(l => drawing.styles[l.s].role === 'cut')) { say('В чертеже нет линий реза — сохранять на сайт нечего'); return; }
  const fefco = String(site.fefco || c.siteFefco || '').trim().slice(0, 24);
  const work = parseFloat(String(site.work).replace(',', '.')) || 0;
  const body = { name: c.name, fileName: (c.name || 'cad').replace(/[\\/:*?"<>|]+/g, '_') + '.cad', scale: 1, drawing, productIds: [...site.productIds], work, fefco };
  const id = c.siteDieId || null;
  const resp = await siteFetch(id ? `/api/admin/eps-dies/${id}` : '/api/admin/eps-dies', { method: id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const die = resp.die;
  patchCur({ siteDieId: die.id, siteWork: work, siteFefco: fefco });
  try { await siteSyncAssignment(die); }
  catch (e) { say(`Штанц сохранён, но до реестра и калькулятора не доведён: ${e.message}`); await loadSiteData(true); return; }
  await loadSiteData(true);
  say(`Сохранено на сайт: ${die.name}, ${fmt(die.w)}×${fmt(die.h)} мм`);
}
// Добавление листа картона в базу сайта (форматы калькулятора). Раньше
// листы заводились только в старом калькуляторе картона, а из CAD их
// можно было лишь выбрать — вернуть создание сюда же, в панель «Сайт»
// рядом со списком штанцев. База перечитывается перед записью, чтобы
// не затереть чужие правки (штанцформы калькулятора сохраняем как есть).
async function siteAddSheet() {
  if (site.sheetSaving) return;
  const d = site.sheetDraft || {};
  const num = v => parseFloat(String(v ?? '').replace(',', '.'));
  const w = num(d.w), l = num(d.l), price = num(d.price);
  if (!(w > 0 && l > 0)) { say('Укажи ширину и длину листа, мм'); return; }
  const name = String(d.name || '').trim().slice(0, 60) || `${fmt(w)}×${fmt(l)}`;
  const boardName = String(d.boardName || '').trim().slice(0, 60);
  site.sheetSaving = true; render();
  try {
    const calc = await siteFetch('/api/admin/carton-calc');
    const db = calc.database || { version: 1, dies: [], formats: [] };
    const formats = [...(db.formats || [])];
    if (formats.some(f => f.w === w && f.l === l && (f.boardName || '') === boardName && (f.name || '') === name)) {
      site.sheetSaving = false; render();
      say('Такой лист уже есть в базе');
      return;
    }
    const format = { id: 'f-' + uid(), name, boardName, w, l, price: Number.isFinite(price) && price > 0 ? price : 0 };
    formats.push(format);
    await siteFetch('/api/admin/carton-calc', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ database: { ...db, formats } }) });
    site.sheetDraft = { name: '', boardName: '', w: '', l: '', price: '' };
    site.sheetSaving = false;
    await loadSiteData(true);
    siteApplyFormat(format.id);
    render();
    say(`Лист добавлен в базу: ${name}`);
  } catch (e) {
    site.sheetSaving = false; render();
    say('Не удалось добавить лист в базу: ' + e.message);
  }
}
function siteSectionHtml() {
  let h = `<section><h2>Сайт СибГофроТорг</h2>`;
  if (site.error) return h + `<p class="warn">${esc(site.error)}</p><div class="row">${act('siteReload', 'Повторить')}</div></section>`;
  if (!site.loaded) return h + `<p>Загружаю штанцы и листы с сайта…</p></section>`;
  h += `<details data-d="siteDies"><summary>Штанцы с сайта (${site.dies.length})</summary><div class="siteblock">`;
  const q = site.query.toLowerCase().split(/\s+/).filter(Boolean);
  const found = site.dies.filter(d => {
    const text = `${d.name} ${d.summary?.fefco || ''} ${d.w}×${d.h} ${(d.summary?.productIds || []).map(pid => site.products.find(p => p.id === pid)?.name || '').join(' ')}`.toLowerCase();
    return q.every(w => text.includes(w));
  }).sort((a, b) => String(a.name).localeCompare(String(b.name), 'ru', { numeric: true }));
  h += `<label class="f">Найти штанц с сайта<input type="text" data-key="siteQuery" value="${esc(site.query)}" placeholder="название, FEFCO, размер"></label><div class="sitedies" style="margin-top:8px">`;
  h += found.map(d => {
    const prodNames = (d.summary?.productIds || []).map(pid => site.products.find(p => p.id === pid)?.name).filter(Boolean);
    const meta = [
      d.fileName ? `файл: ${d.fileName}` : '',
      prodNames.length ? `товаров: ${prodNames.length}${prodNames.length <= 3 ? ' (' + prodNames.join(', ') + ')' : ''}` : '',
      d.summary?.work ? `работа: ${fmt(d.summary.work)} ₽` : ''
    ].filter(Boolean).join(' · ');
    return `<details class="sitedie" data-d="sitedie:${esc(d.id)}"><summary><span class="sitedie__name">${esc(d.name)}</span><small>${fmt(d.w)} × ${fmt(d.h)} мм${d.summary?.fefco ? ` · FEFCO ${esc(d.summary.fefco)}` : ''}${prodNames.length ? ` · товаров: ${prodNames.length}` : ''}</small></summary><div class="sitedie__body"><div class="row">${act('siteOpen', 'Открыть', '', `data-id="${esc(d.id)}"`)}${act('sitePlace', 'На лист', '', `data-id="${esc(d.id)}"`)}</div>${meta ? `<p class="sitedie__meta">${esc(meta)}</p>` : ''}</div></details>`;
  }).join('');
  h += `</div>`;
  if (!found.length) h += `<p>Штанцев не найдено — сохрани текущий чертёж на сайт кнопкой ниже.</p>`;
  h += `</div></details>`;
  const f = siteFormat();
  h += `<details data-d="siteSheets"><summary>Картон и листы (${site.formats.length})${f ? ' — ' + esc(f.name) : ''}</summary><div class="siteblock">`;
  h += `<label class="f" style="margin-top:10px">Лист картона<select data-key="siteFormat">`;
  h += site.formats.map(x => `<option value="${x.id}" ${x.id === site.formatId ? 'selected' : ''}>${esc(x.name)}${x.boardName ? ' · ' + esc(x.boardName) : ''} — ${fmt(x.w)}×${fmt(x.l)}${x.price ? ', ' + fmt(x.price) + ' ₽' : ', цена не задана'}</option>`).join('') || '<option value="">Листов в базе нет</option>';
  h += `</select></label>`;
  if (f && f.price > 0 && f.w > 0 && f.l > 0) h += `<p>${fmt(f.price / ((f.w * f.l) / 1e6))} ₽/м²</p>`;
  const sd = site.sheetDraft || { name: '', boardName: '', w: '', l: '', price: '' };
  h += `<p style="margin-top:12px"><b>Новый лист в базу</b></p>`;
  h += `<label class="f">Название<input type="text" data-key="siteSheetName" maxlength="60" value="${esc(sd.name)}" placeholder="2050×1200 (пусто — по габариту)"></label>`;
  h += `<label class="f" style="margin-top:8px">Марка картона<input type="text" data-key="siteSheetBoard" maxlength="60" value="${esc(sd.boardName)}" placeholder="Т32 BC"></label>`;
  h += `<div class="grid" style="margin-top:8px">${field('Ширина, мм', 'siteSheetW', sd.w, 'min="1"')}${field('Длина, мм', 'siteSheetL', sd.l, 'min="1"')}${field('Цена за лист, ₽', 'siteSheetPrice', sd.price, 'min="0" step="0.01" placeholder="0"')}</div>`;
  h += `<div class="row" style="margin-top:8px">${act('siteAddSheet', site.sheetSaving ? 'Добавляю…' : '+ Добавить лист в базу', '', site.sheetSaving ? 'disabled' : '')}</div>`;
  h += `<p>Лист сразу запишется в базу калькулятора и появится в списке выше. Цену можно не указывать — проставишь позже.</p>`;
  h += `</div></details>`;
  h += `<div class="grid" style="margin-top:10px"><label class="f">FEFCO для сохранения<input type="text" data-key="siteFefco" maxlength="24" value="${esc(site.fefco || cur()?.siteFefco || cur()?.P?.style || '')}" placeholder="0427"></label>${field('Работа за коробку, ₽', 'siteWork', site.work)}</div>`;
  if (site.products.length) {
    h += `<details data-d="siteProducts"><summary>Товары для развёртки${site.productIds.size ? ` (${site.productIds.size} выбрано)` : ''}</summary><div class="siteblock">`;
    const pq = site.prodQuery.toLowerCase();
    const prods = site.products.filter(p => !pq || p.name.toLowerCase().includes(pq)).slice(0, 8);
    h += `<label class="f" style="margin-top:10px">Товары для этой развёртки<input type="text" data-key="siteProdQuery" value="${esc(site.prodQuery)}" placeholder="найти товар"></label><div class="siteprods">`;
    h += prods.map(p => `<label><input type="checkbox" data-site-prod="${p.id}" ${site.productIds.has(p.id) ? 'checked' : ''}><span>${esc(p.name)}</span></label>`).join('') || '<p>Товары не найдены</p>';
    h += `</div></div></details>`;
  }
  h += `<div class="row">${act('siteSave', 'Сохранить на сайт')}</div><p>Текущий чертёж уйдёт в базу штанцев; с товарами — ещё и в реестр FEFCO и калькулятор картона.</p></section>`;
  return h;
}
function sitePriceHtml() {
  let h = `<section><h2>Цена с сайта</h2>`;
  if (site.error) return h + `<p class="warn">${esc(site.error)}</p></section>`;
  if (!site.loaded) return h + `<p>Загружаю листы с сайта…</p></section>`;
  const f = siteFormat();
  if (!f) return h + `<p>Выбери лист картона в панели «Сайт» слева.</p></section>`;
  const c = cur(), b = c ? data(c.ents).box : null;
  let capacity = 0;
  try { if (b && !b.empty) capacity = pack(b.w, b.h, S.sheet).length; } catch { capacity = 0; }
  h += kv('Лист', `${esc(f.name)}${f.boardName ? ' · ' + esc(f.boardName) : ''}`);
  h += kv('Цена листа', f.price > 0 ? fmt(f.price) + ' ₽' : 'не задана');
  if (S.items.length) h += kv('Размещено заготовок', S.items.length);
  if (capacity) h += kv('Помещается на лист', capacity + ' шт.');
  if (f.price > 0 && capacity) {
    const material = f.price / capacity, work = siteWorkOf(c);
    h += kv('Картон за заготовку', fmt(material) + ' ₽') + kv('Работа', fmt(work) + ' ₽') + kv('Итого за коробку', fmt(material + work) + ' ₽');
  } else if (f.price > 0 && !capacity) h += `<p>Заготовка не помещается на выбранный лист по габаритам.</p>`;
  else h += `<p>Укажи цену листа в базе сайта — здесь появится цена коробки.</p>`;
  return h + `</section>`;
}
document.addEventListener('change', e => {
  const p = e.target.closest?.('[data-site-prod]');
  if (!p) return;
  if (p.checked) site.productIds.add(p.dataset.siteProd); else site.productIds.delete(p.dataset.siteProd);
});
if (siteParams.get('mode') === 'sheet') mode = 'sheet';
loadSiteData();

// ── Мост с сайтом СибГофроТорг (добавлен при интеграции, логику CAD не меняет) ──
// Родительская страница админки встраивает CAD в iframe того же origin и шлёт:
//   {type:'carton-cad:get-design', requestId, designId?} — текущий чертёж ей;
//   {type:'carton-cad:load-design', design}               — открыть её чертёж.
// Ответ: {type:'carton-cad:design', requestId, design, designs, sheet}.
window.addEventListener('message', e => {
  if (e.origin !== location.origin || !e.data || typeof e.data !== 'object') return;
  const reply = payload => e.source?.postMessage(payload, location.origin);
  if (e.data.type === 'carton-cad:get-design') {
    const d = S.designs.find(x => x.id === e.data.designId) || cur();
    const replyDesign = d ? { id: d.id, name: d.name, d: d.d, P: d.P || null, R: d.R || null, edited: !!d.edited, ents: d.ents } : null;
    reply({ type: 'carton-cad:design', requestId: e.data.requestId ?? null, design: replyDesign,
      designs: S.designs.map(x => { const b = data(x.ents).box; return { id: x.id, name: x.name, w: b.w, h: b.h }; }),
      sheet: S.sheet, mode });
    return;
  }
  if (e.data.type === 'carton-cad:load-design') {
    const src = e.data.design;
    const size = { l: 4, c: 8, m: 2 };
    if (!src || !Array.isArray(src.ents)) { say('Некорректный чертёж для CAD'); return; }
    const ents = src.ents.filter(en => size[en.k] === en.p?.length && en.p.every(Number.isFinite) && ['cut', 'crease', 'guide'].includes(en.t))
      .map(en => ({ ...en, id: uid() }));
    if (!ents.length) { say('В чертеже нет линий для CAD'); return; }
    draft.sel.clear();
    addDesign({ id: uid(), name: String(src.name || 'Штанц из базы').slice(0, 60), d: clamp(+src.d || 3, 0.2, 12),
      edited: !!src.edited, P: null, R: null, ents });
    setMode('draft');
    say('Штанц загружен в CAD');
  }
});

render();
requestAnimationFrame(() => requestAnimationFrame(() => show3(true)));