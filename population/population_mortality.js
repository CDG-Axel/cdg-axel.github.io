// population_mortality.js — разбор данных WPP 2024 (Median) для исследования весов w(a).
// Режимы: CLI `node population_mortality.js <данные.csv|.gz> <команда> ...` (TSV в stdout)
//         модуль `import { loadData, runCli } from './population_mortality.js'` (при импорте ничего не запускается).
// Документация: population_mortality.md
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

export const COMMANDS = {
  survey: 'охват по показателям: строки, страны, пол, годы, возрасты, пропуски, дубли',
  ages: '<indicator> возрасты (AgeStart) показателя по странам: число и список',
  e0check: 'e0 из m(79) и q(81) по формулам модели против показателя 61, по странам и полам',
  ranges: 'допустимость значений: m>0, 0<q<=1, q(100+)=1, невозрастание e0 и m(100+) по странам и полам',
  rho: '<t> [iso,..] возраст × страна·пол: r(a,t)/Δe0(t), r = ln m_a(t)/m_a(2025), Δe0 = e0(t) − e0(2025)',
  rhot: '<iso> <sex> возраст × годы (через запятую): r(a,t)/Δe0(t)',
  wnorm: '<t> [iso,..] возраст × страна·пол: ρ(a,t)/ρ̄(t), ρ̄ = среднее ρ по группам 15–64; строка de0 = Δe0(t)',
  wstat: '<t> возраст × (медиана, min, max по 8 странам) отдельно для М и Ж, нормированный профиль',
  rises: 'пары (страна, пол, возраст, год), где m(a) выросла к предыдущему году',
  wdrift: '<iso> <sex> <t1,t2,..> нормированный профиль по годам + RMS отличия от первого года',
  levels: 'численность закрытой когорты по ООН: 65+, 85+, 95+, 100+ в 2050, 2075, 2100 по странам (оба пола, людей)',
  bandnet: 'закрытая когорта, схема A: знаковая ошибка числа смертей по полосам возраста в % от смертей ООН (взаимная компенсация), по странам',
  pca: 'сколько независимых факторов в изменении ln m(a) во времени: доли дисперсии 1-й и 2-й компонент по рядам и совпадение 1-й компоненты с w~',
  local: 'локальный профиль w_loc(a) = Δln m_a / среднее Δln m по 15–64 за 5 лет, по корзинам e0 (своего пола): медиана и размах по странам; ищем единую кривую w(a, e0)',
  compare: '<model.json> сравнение выгрузки основной модели (одна страна) с ООН: население и возрастные группы по периодам, смерти, k модели против k схемы A',
  bandpop: 'знаковая ошибка смертей схемы A по полосам возраста в населении ООН (с рождениями и миграцией), % от смертей ООН, по странам',
  hist: 'этап A: страна × пол: годы, диапазон e0 (с годами), годы-шоки по правилу (скачок Δe0 против соседей) и COVID 2020–2022; 2024+ считается прогнозом ООН',
  drops: '[минимум падения, лет; по умолчанию 1] эпизоды падения e0 (от пика до минимума, 1950–2023) по странам и полам: пик, минимум, падение, год восстановления; для разбора причин',
  wloc: '[W=10] [none — без исключения шоков] этап B, шаг 1: локальный профиль улучшения w_loc(a) по корзинам e0 (35–90), по полам: медиана и межстрановой разброс; окна W лет, только Δe0 >= 1, без шоков',
  pcaw: '[W=10] этап B, шаг 1: главные компоненты профилей улучшения Δ(−ln m)/Δe0 по всем окнам: доли, нагрузки, связь баллов с e0 и годом',
  attrib: '[W=10] этап B, шаг 2: что объясняет профиль: e0 / e0 и год / страна; в выборке, страна вне выборки, время вне выборки; по полосам возраста',
  devs: '[W=10] этап B, шаг 3: каталог отклонений: самые большие необъяснённые окна (с шоками), устойчивость отклонений страны (две половины), сдвиг страны по e0 против постоянной добавки',
  h4: '[W=10] этап B, шаг 3: гипотеза H4 (расстояние до границы): модели с отрывом ln m страны от лучшей в мире в том же возрасте и годе; в выборке, страна вне выборки, время вне выборки',
  hbins: 'этап A: корзины e0 по 5 лет: число точек (страна·пол·год без шоков) и стран, отдельно по полам; точки только 1950–2023',
  fit: 'веса схем по полам и странам (E1: все периоды): scheme iso sex age w [v]',
  mq: 'прямое сравнение m и q с ООН без населения: сводка по схемам, по странам, карты возраст × период (A, PC1)',
  eval: 'схема × страна × метрики этапа 2 (A, B1/B2, C1/C2, P2, Q2); B2/P2/Q2/C2: страна вне выборки и подгонка по 2025–2069',
  stab: 'метрика 4: устойчивость при e0 50–100 по схемам (подгонка по всем периодам)',
  kinks: 'год × средний |вторая разность| e0 и ln m(65): где ряд ломается (узлы интерполяции)',
};

export const AGE_N = [1, 4, ...Array(19).fill(5)]; // ширина групп 0, 1–4, 5–9 … 95–99; 100+ открытая
export const AGES = [0, 1, ...Array.from({ length: 19 }, (_, i) => 5 * (i + 1)), 100];

/** Индексирует записи: Map "ind|iso|sex|t" -> массив значений по возрастам (в порядке AGES) либо число для e0. */
export function index(rows) {
  const m = new Map();
  for (const r of rows) {
    const k = `${r.ind}|${r.iso}|${r.sex}|${r.t}`;
    if (r.ind === 61) { m.set(k, r.v); continue; }
    if (!m.has(k)) m.set(k, new Array(r.ind === 46 ? 21 : 22).fill(NaN));
    const i = r.ind === 46 ? r.age / 5 : AGES.indexOf(r.age);
    if (i >= 0) m.get(k)[i] = r.v;
  }
  return m;
}

/** e0 по формулам модели: d = l·q, L = d/m (100+: L = l/m), e0 = ΣL при l0 = 1. */
export function e0FromMQ(mx, qx) {
  let l = 1, e = 0;
  for (let i = 0; i < 21; i++) { const d = l * qx[i]; e += d / mx[i]; l -= d; }
  return e + l / mx[21];
}

/** Читает .csv или .csv.gz (определяется по сигнатуре gzip), возвращает массив записей. */
export function loadData(path) {
  let buf = readFileSync(path);
  if (buf[0] === 0x1f && buf[1] === 0x8b) buf = gunzipSync(buf);
  const text = buf.toString('utf8').replace(/^﻿/, '');
  const lines = text.split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(',');
  const col = Object.fromEntries(head.map((h, i) => [h, i]));
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const p = lines[i].split(',');
    rows.push({
      ind: +p[col.IndicatorId], iso: p[col.Iso3], t: +p[col.Time], variant: +p[col.VariantId],
      sex: +p[col.SexId], age: +p[col.AgeStart], v: +p[col.Value],
    });
  }
  return rows;
}

const uniq = (a) => [...new Set(a)].sort((x, y) => x - y);
const rng = (a) => (a.length ? `${a[0]}..${a[a.length - 1]}` : '');

function survey(rows, out) {
  out(['ind', 'rows', 'iso', 'sex', 'variant', 'years', 'nYears', 'nAges', 'ageRange', 'expected', 'missing', 'dups', 'nonFinite'].join('\t'));
  for (const ind of uniq(rows.map((r) => r.ind))) {
    const s = rows.filter((r) => r.ind === ind);
    const iso = [...new Set(s.map((r) => r.iso))].sort(), sex = uniq(s.map((r) => r.sex));
    const t = uniq(s.map((r) => r.t)), a = uniq(s.map((r) => r.age));
    const keys = new Set(s.map((r) => `${r.iso}|${r.sex}|${r.t}|${r.age}|${r.variant}`));
    const expected = iso.length * sex.length * t.length * a.length;
    out([ind, s.length, iso.length, sex.join('+'), uniq(s.map((r) => r.variant)).join('+'), rng(t), t.length, a.length, rng(a),
      expected, expected - keys.size, s.length - keys.size, s.filter((r) => !Number.isFinite(r.v)).length].join('\t'));
  }
}

function ages(rows, out, ind) {
  out(['iso', 'sex', 'nAges', 'ages'].join('\t'));
  const s = rows.filter((r) => r.ind === +ind);
  for (const iso of [...new Set(s.map((r) => r.iso))].sort())
    for (const sex of uniq(s.map((r) => r.sex))) {
      const a = uniq(s.filter((r) => r.iso === iso && r.sex === sex).map((r) => r.age));
      out([iso, sex, a.length, a.join(',')].join('\t'));
    }
}

const keysOf = (rows) => ({
  iso: [...new Set(rows.map((r) => r.iso))].sort(), sex: uniq(rows.map((r) => r.sex)), t: uniq(rows.filter((r) => r.ind === 61).map((r) => r.t)),
});

function e0check(rows, out) {
  const ix = index(rows), K = keysOf(rows);
  out(['iso', 'sex', 'maxAbsDiff', 'atYear', 'meanAbsDiff'].join('\t'));
  for (const iso of K.iso) for (const sex of K.sex) {
    let mx = 0, at = 0, sum = 0;
    for (const t of K.t) {
      const d = Math.abs(e0FromMQ(ix.get(`79|${iso}|${sex}|${t}`), ix.get(`81|${iso}|${sex}|${t}`)) - ix.get(`61|${iso}|${sex}|${t}`));
      sum += d; if (d > mx) { mx = d; at = t; }
    }
    out([iso, sex, mx.toFixed(4), at, (sum / K.t.length).toFixed(5)].join('\t'));
  }
}

function ranges(rows, out) {
  const ix = index(rows), K = keysOf(rows);
  out(['iso', 'sex', 'minM', 'maxQ', 'q100not1', 'e0Decreases', 'm100Decreases', 'mRisesAny(age,year pairs)'].join('\t'));
  for (const iso of K.iso) for (const sex of K.sex) {
    let minM = Infinity, maxQ = 0, q100 = 0, e0dec = 0, m100dec = 0, rise = 0;
    for (let j = 0; j < K.t.length; j++) {
      const t = K.t[j], m = ix.get(`79|${iso}|${sex}|${t}`), q = ix.get(`81|${iso}|${sex}|${t}`);
      minM = Math.min(minM, ...m); maxQ = Math.max(maxQ, ...q.slice(0, 21)); if (Math.abs(q[21] - 1) > 1e-9) q100++;
      if (j > 0) {
        const t0 = K.t[j - 1], mp = ix.get(`79|${iso}|${sex}|${t0}`);
        if (ix.get(`61|${iso}|${sex}|${t}`) < ix.get(`61|${iso}|${sex}|${t0}`)) e0dec++;
        if (m[21] < mp[21]) m100dec++;
        for (let a = 0; a < 22; a++) if (m[a] > mp[a] * (1 + 1e-9)) rise++;
      }
    }
    out([iso, sex, minM.toExponential(2), maxQ.toFixed(4), q100, e0dec, m100dec, rise].join('\t'));
  }
}

/** r(a,t)/Δe0(t) для одной страны и пола; массив по 22 возрастам. */
export function rhoAt(ix, iso, sex, t) {
  const m0 = ix.get(`79|${iso}|${sex}|2025`), m = ix.get(`79|${iso}|${sex}|${t}`);
  const de = ix.get(`61|${iso}|${sex}|${t}`) - ix.get(`61|${iso}|${sex}|2025`);
  return m.map((v, a) => Math.log(v / m0[a]) / de);
}

function rho(rows, out, t, list) {
  const ix = index(rows), K = keysOf(rows), isos = list ? list.split(',') : K.iso;
  out(['age', ...isos.flatMap((i) => K.sex.map((s) => `${i}${s === 1 ? 'M' : 'F'}`))].join('\t'));
  const cols = isos.flatMap((i) => K.sex.map((s) => rhoAt(ix, i, s, +t)));
  AGES.forEach((age, a) => out([age, ...cols.map((c) => c[a].toFixed(4))].join('\t')));
}

function rhot(rows, out, iso, sex, years) {
  const ix = index(rows), ts = years.split(',').map(Number), cols = ts.map((t) => rhoAt(ix, iso, +sex, t));
  out(['age', ...ts].join('\t'));
  AGES.forEach((age, a) => out([age, ...cols.map((c) => c[a].toFixed(4))].join('\t')));
}

const REF = AGES.map((a) => a >= 15 && a <= 60); // группы 15–19 … 60–64

/** Нормированный профиль ρ(a,t)/среднее ρ по группам 15–64. */
export function wnormAt(ix, iso, sex, t) {
  const r = rhoAt(ix, iso, sex, t), ref = r.filter((_, i) => REF[i]).reduce((x, y) => x + y, 0) / REF.filter(Boolean).length;
  return r.map((v) => v / ref);
}

function wnorm(rows, out, t, list) {
  const ix = index(rows), K = keysOf(rows), isos = list ? list.split(',') : K.iso;
  const cols = isos.flatMap((i) => K.sex.map((s) => [`${i}${s === 1 ? 'M' : 'F'}`, wnormAt(ix, i, s, +t), ix.get(`61|${i}|${s}|${t}`) - ix.get(`61|${i}|${s}|2025`)]));
  out(['age', ...cols.map((c) => c[0])].join('\t'));
  out(['de0', ...cols.map((c) => c[2].toFixed(2))].join('\t'));
  AGES.forEach((age, a) => out([age, ...cols.map((c) => c[1][a].toFixed(2))].join('\t')));
}

const quant = (v, q) => { const a = [...v].sort((x, y) => x - y), p = (a.length - 1) * q, i = Math.floor(p); return a[i] + (a[Math.min(i + 1, a.length - 1)] - a[i]) * (p - i); };

function wstat(rows, out, t) {
  const ix = index(rows), K = keysOf(rows);
  const byS = K.sex.map((s) => K.iso.map((i) => wnormAt(ix, i, s, +t)));
  out(['age', 'M_med', 'M_min', 'M_max', 'F_med', 'F_min', 'F_max'].join('\t'));
  AGES.forEach((age, a) => out([age, ...byS.flatMap((c) => { const v = c.map((x) => x[a]); return [quant(v, 0.5), Math.min(...v), Math.max(...v)].map((x) => x.toFixed(2)); })].join('\t')));
}

function rises(rows, out) {
  const ix = index(rows), K = keysOf(rows);
  out(['iso', 'sex', 'age', 'year', 'dlnm'].join('\t'));
  for (const iso of K.iso) for (const sex of K.sex) for (const t of K.t.slice(1)) {
    const m = ix.get(`79|${iso}|${sex}|${t}`), p = ix.get(`79|${iso}|${sex}|${t - 1}`);
    m.forEach((v, a) => { if (v > p[a] * (1 + 1e-9)) out([iso, sex, AGES[a], t, Math.log(v / p[a]).toExponential(2)].join('\t')); });
  }
}

function wdrift(rows, out, iso, sex, years) {
  const ix = index(rows), ts = years.split(',').map(Number), cols = ts.map((t) => wnormAt(ix, iso, +sex, t));
  out(['age', ...ts].join('\t'));
  AGES.forEach((age, a) => out([age, ...cols.map((c) => c[a].toFixed(2))].join('\t')));
  out(['rms_vs_first', ...cols.map((c) => Math.sqrt(c.reduce((s, v, a) => s + (v - cols[0][a]) ** 2, 0) / c.length).toFixed(3))].join('\t'));
}

function kinks(rows, out) {
  const ix = index(rows), K = keysOf(rows);
  out(['year', 'mean|d2 e0|', 'mean|d2 ln m65|'].join('\t'));
  for (let j = 1; j < K.t.length - 1; j++) {
    let a = 0, b = 0, n = 0;
    for (const iso of K.iso) for (const sex of K.sex) {
      const f = (t) => ix.get(`61|${iso}|${sex}|${t}`), g = (t) => Math.log(ix.get(`79|${iso}|${sex}|${t}`)[AGES.indexOf(65)]);
      const [p, c, nx] = [K.t[j - 1], K.t[j], K.t[j + 1]];
      a += Math.abs(f(p) - 2 * f(c) + f(nx)); b += Math.abs(g(p) - 2 * g(c) + g(nx)); n++;
    }
    out([K.t[j], (a / n).toFixed(4), (b / n).toFixed(5)].join('\t'));
  }
}

// ===================== Этап 2: схемы и метрики =====================
const NP = 15; // периоды 2025–2030 … 2095–2100
export const WA = AGES.map((a) => (a <= 80 ? 1 : a < 100 ? 1 - (a - 80) / 20 : 0)); // схема A: w по началу группы
const REFIDX = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]; // группы 15 … 60
const PS_ALL = Array.from({ length: NP }, (_, i) => i);
const PS_FIT = [0, 1, 2, 3, 4, 5, 6, 7, 8]; // подгонка «по времени»: периоды до 2070
const G = (t) => (t <= 1 ? 0 : t - 1); // группа таблицы -> группа населения
const meanRef = (w) => REFIDX.reduce((s, i) => s + w[i], 0) / REFIDX.length;
const avg = (a, b) => a.map((v, i) => (v + b[i]) / 2);
const clone = (sp) => ({ w: sp.w.slice(), v: sp.v ? sp.v.slice() : null, lev: !!sp.lev });

/** Таблица дожития по m и q (22 группы): l, d, L. */
export function lifeTable(m, q) {
  const l = new Array(22), d = new Array(22), L = new Array(22);
  let li = 1;
  for (let a = 0; a < 21; a++) { l[a] = li; d[a] = li * q[a]; L[a] = d[a] / m[a]; li -= d[a]; }
  l[21] = li; d[21] = li; L[21] = li / m[21];
  return { l, d, L };
}
/** Коэффициенты дожития за 5 лет по 21 группе населения. */
export function survival(L, m21) {
  const S = new Array(21);
  S[0] = L[2] / (L[0] + L[1]);
  for (let j = 1; j <= 18; j++) S[j] = L[j + 2] / L[j + 1];
  S[19] = L[21] / L[20];
  S[20] = Math.exp(-5 * m21);
  return S;
}
export function step(N, S) {
  const R = new Array(21).fill(0);
  for (let j = 0; j < 19; j++) R[j + 1] = N[j] * S[j];
  R[20] = N[19] * S[19] + N[20] * S[20];
  return R;
}
const exAt = (tab, i) => { let s = 0; for (let j = i; j < 22; j++) s += tab.L[j]; return s / tab.l[i]; };
const qFrom = (neff, m) => m.slice(0, 21).map((v, a) => -Math.expm1(-neff[a] * v));

/** Ряды «страна × пол»: база 2025, n_eff, население 2025, периоды ООН (среднее лет y0+2 и y0+3). */
export function buildSeries(ix) {
  const out = [];
  for (const iso of ['CHN', 'DEU', 'FRA', 'GBR', 'IND', 'JPN', 'RUS', 'USA']) for (const sex of [1, 2]) {
    const m0 = ix.get(`79|${iso}|${sex}|2025`), q0 = ix.get(`81|${iso}|${sex}|2025`);
    const neff = m0.slice(0, 21).map((m, a) => -Math.log(1 - q0[a]) / m);
    const s = { iso, sex, m0, q0, neff, pop0: ix.get(`46|${iso}|${sex}|2025`), per: [], e0b: lifeTable(m0, q0).L.reduce((a, b) => a + b, 0) };
    let N = s.pop0.slice();
    s.N = [N];
    for (let p = 0; p < NP; p++) {
      const ya = 2025 + 5 * p + 2, yb = ya + 1, g = (i, y) => ix.get(`${i}|${iso}|${sex}|${y}`);
      const mU = avg(g(79, ya), g(79, yb)), qU = avg(g(81, ya), g(81, yb));
      const tab = lifeTable(mU, qU), S = survival(tab.L, mU[21]), popU = avg(g(46, ya), g(46, yb));
      const Dc = [], Dp = [];
      for (let t = 0; t < 22; t++) {
        const Lg = G(t) === 0 ? tab.L[0] + tab.L[1] : tab.L[t];
        Dc.push(N[G(t)] * tab.d[t] / Lg); Dp.push(popU[G(t)] * tab.d[t] / Lg);
      }
      s.per.push({ mU, qU, e0t: (g(61, ya) + g(61, yb)) / 2, tab, S, e65: exAt(tab, 14), e80: exAt(tab, 17), e0tab: exAt(tab, 0), Dc, Dp, N: N.slice(),
        r: mU.map((v, a) => Math.log(v / m0[a])) });
      N = step(N, S); s.N.push(N);
    }
    out.push(s);
  }
  return out;
}

const zOf = (s, tgt) => ((s.e0b + tgt) / 2 - 80) / 10; // уровень e0 схемы L: середина между e0 базы и целью, в десятках лет от 80
const expo = (sp, k, z = 0) => sp.w.map((x, a) => (sp.lev ? Math.max(0, x + sp.v[a] * z) * k : x * k + (sp.v ? sp.v[a] * k * k : 0)));
function e0Of(s, E) {
  let l = 1, e = 0;
  for (let a = 0; a < 21; a++) {
    const m = s.m0[a] * Math.exp(E[a]), q = -Math.expm1(-s.neff[a] * m), d = l * q;
    e += d / m; l -= d;
  }
  return e + l / (s.m0[21] * Math.exp(E[21]));
}
/** Подбор κ = ln k бисекцией так, чтобы e0 схемы равнялась цели. e0 убывает по κ. */
export function solveK(s, sp, tgt) {
  let lo = -10, hi = 10;
  const f = (k) => e0Of(s, expo(sp, k, zOf(s, tgt))) - tgt;
  if (f(lo) < 0) return { k: lo, ok: false };
  if (f(hi) > 0) return { k: hi, ok: false };
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
  return { k: (lo + hi) / 2, ok: true };
}
/** Таблица схемы для периода: m', q' = 1 − exp(−n_eff·m'), L, S, e(65), e(80). */
export function schemeAt(s, sp, k, tgt) {
  const E = expo(sp, k, zOf(s, tgt)), m = s.m0.map((v, a) => v * Math.exp(E[a])), q = qFrom(s.neff, m), tab = lifeTable(m, q);
  return { m, q, tab, S: survival(tab.L, m[21]), e65: exAt(tab, 14), e80: exAt(tab, 17), E };
}

// ---- подгонка ----
const wmedian = (v, w) => {
  const idx = v.map((_, i) => i).sort((i, j) => v[i] - v[j]), tot = w.reduce((a, b) => a + b, 0);
  let c = 0; for (const i of idx) { c += w[i]; if (c >= tot / 2) return v[i]; }
  return v[idx[idx.length - 1]];
};
const LAMBDA = 0.1; // доля равномерной массы в весах подгонки: возрасты с ничтожной смертностью не остаются «без присмотра»
function weightsFor(sl, ps) {
  return sl.map((s) => {
    const tot = ps.reduce((a, p) => a + s.per[p].Dp.reduce((x, y) => x + y, 0), 0), u = LAMBDA / (22 * ps.length);
    return s.per.map((pr, p) => (ps.includes(p) ? pr.Dp.map((x) => (1 - LAMBDA) * x / tot + u) : pr.Dp.map(() => 0)));
  });
}
function makeObj(sl, ps, wts) {
  return (sp) => {
    let tot = 0;
    sl.forEach((s, si) => { for (const p of ps) {
      const { k, ok } = solveK(s, sp, s.per[p].e0t), E = expo(sp, k, zOf(s, s.per[p].e0t)), w = wts[si][p], r = s.per[p].r;
      for (let t = 0; t < 22; t++) tot += w[t] * Math.abs(E[t] - r[t]);
      if (!ok) tot += 1;
    } });
    return tot / sl.length;
  };
}
function irls(r, k, W, x2s) { // min Σ W|r − w x1 − v x2|, x1 = κ, x2 = κ² (Q) или κ·z (L)
  let w = 0, v = 0;
  for (let it = 0; it < 30; it++) {
    let a11 = 1e-9, a12 = 0, a22 = 1e-9, b1 = 0, b2 = 0;
    for (let i = 0; i < r.length; i++) {
      const x1 = k[i], x2 = x2s[i], u = W[i] / Math.max(Math.abs(r[i] - w * x1 - v * x2), 1e-4);
      a11 += u * x1 * x1; a12 += u * x1 * x2; a22 += u * x2 * x2; b1 += u * x1 * r[i]; b2 += u * x2 * r[i];
    }
    const det = a11 * a22 - a12 * a12; if (Math.abs(det) < 1e-18) break;
    w = (b1 * a22 - b2 * a12) / det; v = (a11 * b2 - a12 * b1) / det;
  }
  return [w, v];
}
const clampW = (x) => Math.max(0, Math.min(6, x)); // w ≥ 0: m не растёт с ростом e0
/** Профиль w (вид 'B') или w и v (вид 'Q'): чередование «κ по e0» ↔ «профиль по ошибке m», затем подгонка по координатам. */
export function fitProfile(sl, ps, kind) {
  const wts = weightsFor(sl, ps), obj = makeObj(sl, ps, wts);
  let sp = { w: WA.slice(), v: kind !== 'B' ? Array(22).fill(0) : null, lev: kind === 'L' };
  if (kind !== 'B') sp = { w: fitProfile(sl, ps, 'B').sp.w.slice(), v: Array(22).fill(0), lev: kind === 'L' }; // старт Q и L — решение B
  let best = obj(sp), bs = clone(sp);
  for (let it = 0; it < 40; it++) {
    const ks = sl.map((s) => ps.map((p) => solveK(s, sp, s.per[p].e0t).k)), nw = sp.w.slice(), nv = sp.v ? sp.v.slice() : null;
    for (let a = 0; a < 22; a++) {
      const r = [], k = [], W = [], x2 = [];
      sl.forEach((s, si) => ps.forEach((p, pi) => { const kk = ks[si][pi], ww = wts[si][p][a]; if (Math.abs(kk) > 1e-6 && ww > 0) { r.push(s.per[p].r[a]); k.push(kk); W.push(ww); x2.push(kind === 'L' ? kk * zOf(s, s.per[p].e0t) : kk * kk); } }));
      if (!r.length) continue;
      if (kind === 'B') nw[a] = clampW(wmedian(r.map((x, i) => x / k[i]), W.map((x, i) => x * Math.abs(k[i]))));
      else { const [w, v] = irls(r, k, W, x2); nw[a] = clampW(w); nv[a] = Math.max(-2, Math.min(2, v)); }
    }
    let acc = false; // демпфированный шаг: α = 1, ½, ¼, ⅒
    for (const al of [1, 0.5, 0.25, 0.1]) {
      const c2 = { w: sp.w.map((x, i) => x + al * (nw[i] - x)), v: sp.v ? sp.v.map((x, i) => x + al * (nv[i] - x)) : null, lev: sp.lev }, o = obj(c2);
      if (o < best - 1e-10) { best = o; bs = c2; sp = c2; acc = true; break; }
    }
    if (!acc) break;
  }
  for (const d of [0.3, 0.15, 0.08, 0.04, 0.02]) for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < 22; a++) for (const sg of [1, -1]) {
      const tr = clone(bs); tr.w[a] = Math.max(0, tr.w[a] + sg * d); const o = obj(tr); if (o < best - 1e-10) { best = o; bs = tr; }
    }
    if (kind !== 'B') for (let a = 0; a < 22; a++) for (const sg of [1, -1]) {
      const tr = clone(bs); tr.v[a] += sg * d / 4; const o = obj(tr); if (o < best - 1e-10) { best = o; bs = tr; }
    }
  }
  const c = 1 / meanRef(bs.w);
  bs = { w: bs.w.map((x) => x * c), v: bs.v ? bs.v.map((x) => x * (bs.lev ? c : c * c)) : null, lev: bs.lev };
  return { sp: bs, obj: best };
}
/** Параметрическая схема P: c0 (0–14), 1 (15–64), c1 (65–79), c2 (80), линейно к c3 (100+). */
export const pToW = (c) => AGES.map((a) => Math.max(0, a <= 10 ? c[0] : a <= 60 ? 1 : a <= 75 ? c[1] : a === 80 ? c[2] : a < 100 ? c[2] + (c[3] - c[2]) * (a - 80) / 20 : c[3]));
function nelderMead(f, x0, st, iters = 250) {
  const n = x0.length; let P = [x0.slice(), ...x0.map((_, i) => x0.map((v, j) => (i === j ? v + st : v)))], F = P.map(f);
  for (let it = 0; it < iters; it++) {
    const o = F.map((_, i) => i).sort((a, b) => F[a] - F[b]); P = o.map((i) => P[i]); F = o.map((i) => F[i]);
    const c = P[0].map((_, j) => P.slice(0, n).reduce((s, p) => s + p[j], 0) / n), at = (t) => c.map((v, j) => v + t * (P[n][j] - v));
    const xr = at(-1), fr = f(xr);
    if (fr < F[0]) { const xe = at(-2), fe = f(xe); if (fe < fr) { P[n] = xe; F[n] = fe; } else { P[n] = xr; F[n] = fr; } }
    else if (fr < F[n - 1]) { P[n] = xr; F[n] = fr; }
    else { const xc = at(0.5), fc = f(xc); if (fc < F[n]) { P[n] = xc; F[n] = fc; } else for (let i = 1; i <= n; i++) { P[i] = P[0].map((v, j) => v + 0.5 * (P[i][j] - v)); F[i] = f(P[i]); } }
  }
  const b = F.indexOf(Math.min(...F)); return { x: P[b], f: F[b] };
}
export function fitP(sl, ps) {
  const obj = makeObj(sl, ps, weightsFor(sl, ps)), r = nelderMead((c) => obj({ w: pToW(c), v: null }), [1.5, 1, 1, 0.1], 0.3);
  return { sp: { w: pToW(r.x), v: null }, c: r.x, obj: r.f };
}

// ---- метрики ----
const BANDS = [[0, 3], [4, 13], [14, 17], [18, 21]]; // 0–14, 15–64, 65–84, 85+ (индексы групп таблицы 22 групп)
export const GRP = { 65: 13, 85: 17, 95: 19, 100: 20 };
/** Метрики для пары рядов (М, Ж) одной страны. specs: [spM, spF]. */
export function metricsCountry(ss, specs) {
  const R = { n: {}, e65: Array(NP).fill(0), e80: Array(NP).fill(0), m2c: 0, m2cd: 0, m2p: 0, m2pd: 0, band: BANDS.map(() => [0, 0]),
    sNum: 0, sDen: 0, dthNum: Array(NP).fill(0), dthDen: Array(NP).fill(0), unreach: 0, sMaxGrp: 0 };
  for (const yr of [2050, 2075, 2100]) for (const g of Object.keys(GRP)) R.n[`${g}_${yr}`] = [0, 0]; // [ООН, схема]
  ss.forEach((s, si) => {
    let NS = s.pop0.slice();
    for (let p = 0; p < NP; p++) {
      const pr = s.per[p], { k, ok } = solveK(s, specs[si], pr.e0t), sc = schemeAt(s, specs[si], k, pr.e0t);
      if (!ok) R.unreach++;
      R.e65[p] += (sc.e65 - pr.e65) / ss.length; R.e80[p] += (sc.e80 - pr.e80) / ss.length;
      for (let t = 0; t < 22; t++) {
        const e = Math.abs(Math.log(sc.m[t] / pr.mU[t]));
        R.m2c += pr.Dc[t] * e; R.m2cd += pr.Dc[t]; R.m2p += pr.Dp[t] * e; R.m2pd += pr.Dp[t];
        BANDS.forEach((b, bi) => { if (t >= b[0] && t <= b[1]) { R.band[bi][0] += pr.Dp[t] * e; R.band[bi][1] += pr.Dp[t]; } });
      }
      let dn = 0, dd = 0;
      for (let g = 0; g < 21; g++) { const dS = sc.S[g] - pr.S[g], w = pr.N[g]; R.sNum += w * Math.abs(dS); R.sDen += w; R.sMaxGrp = Math.max(R.sMaxGrp, Math.abs(dS)); dn += w * (pr.S[g] - sc.S[g]); dd += w * (1 - pr.S[g]); }
      R.dthNum[p] += dn; R.dthDen[p] += dd;
      NS = step(NS, sc.S);
      const yr = 2025 + 5 * (p + 1);
      if (yr === 2050 || yr === 2075 || yr === 2100) for (const g of Object.keys(GRP)) {
        const sum = (arr) => arr.slice(GRP[g]).reduce((x, y) => x + y, 0);
        R.n[`${g}_${yr}`][0] += sum(s.N[p + 1]); R.n[`${g}_${yr}`][1] += sum(NS);
      }
    }
  });
  return R;
}
const pct = (a, b) => (100 * (b - a) / a);
const f2 = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : 'NaN');
export const METRIC_COLS = ['d65_2050%', 'd65_2075%', 'd65_2100%', 'd85_2050%', 'd85_2075%', 'd85_2100%', 'd95_2100%', 'd100_2100%', 'dN85_2100', 'e65_mae', 'e65_2100', 'e80_mae', 'e80_2100',
  'lnm_closed', 'lnm_pop', 'lnm_0-14', 'lnm_15-64', 'lnm_65-84', 'lnm_85+', 'dS_pp', 'dS_max_pp', 'dth_mae%', 'dth_max%', 'unreach'];
export function metricRow(R) {
  const n = R.n, mae = (a) => a.reduce((s, x) => s + Math.abs(x), 0) / a.length;
  const dth = R.dthNum.map((x, p) => 100 * x / R.dthDen[p]);
  return [pct(n['65_2050'][0], n['65_2050'][1]), pct(n['65_2075'][0], n['65_2075'][1]), pct(n['65_2100'][0], n['65_2100'][1]), pct(n['85_2050'][0], n['85_2050'][1]), pct(n['85_2075'][0], n['85_2075'][1]), pct(n['85_2100'][0], n['85_2100'][1]),
    pct(n['95_2100'][0], n['95_2100'][1]), pct(n['100_2100'][0], n['100_2100'][1]), n['85_2100'][1] - n['85_2100'][0], mae(R.e65), R.e65[NP - 1], mae(R.e80), R.e80[NP - 1],
    R.m2c / R.m2cd, R.m2p / R.m2pd, ...R.band.map((b) => b[0] / b[1]), 100 * R.sNum / R.sDen, 100 * R.sMaxGrp, mae(dth), Math.max(...dth.map(Math.abs)), R.unreach];
}


// ---- прямое сравнение m и q с ООН (без населения) ----
/** Относительные отклонения m'/m_ООН − 1 и q'/q_ООН − 1 по периодам и группам для одного ряда. */
export function relErrors(s, sp) {
  const relM = [], relQ = [];
  for (let p = 0; p < NP; p++) {
    const pr = s.per[p], { k } = solveK(s, sp, pr.e0t), sc = schemeAt(s, sp, k, pr.e0t);
    relM.push(sc.m.map((m, t) => m / pr.mU[t] - 1)); relQ.push(sc.q.map((q, t) => q / pr.qU[t] - 1));
  }
  return { relM, relQ };
}
/** Средний модуль отклонения в %: по всем группам (all), по полосам возраста, с весом смертей ООН (w). kind 'm' или 'q'. */
export function aggErr(ss, errs, ps, kind) {
  const T = kind === 'm' ? 22 : 21, tot = { all: [0, 0], w: [0, 0], band: BANDS.map(() => [0, 0]) };
  ss.forEach((s, i) => ps.forEach((p) => {
    const rel = kind === 'm' ? errs[i].relM[p] : errs[i].relQ[p];
    for (let t = 0; t < T; t++) {
      const e = Math.abs(rel[t]) * 100, D = s.per[p].Dp[t];
      tot.all[0] += e; tot.all[1]++; tot.w[0] += D * e; tot.w[1] += D;
      BANDS.forEach((b, bi) => { if (t >= b[0] && t <= b[1]) { tot.band[bi][0] += e; tot.band[bi][1]++; } });
    }
  }));
  return [tot.all, ...tot.band, tot.w].map((x) => x[0] / x[1]);
}

/** Подгонка всех схем (по полу): возвращает specs[схема][метка_оценки][iso] = [spМ, spЖ]. */
export function fitAll(series, log = () => {}) {
  const bySex = (sx) => series.filter((s) => s.sex === sx), isos = [...new Set(series.map((s) => s.iso))];
  const res = { A: {}, B1: {}, B2: {}, C1: {}, C2: {}, P1: {}, P2: {}, PC1: {}, PC2: {}, Q1: {}, Q2: {}, L1: {}, L2: {} };
  const put = (name, iso, sx, sp) => { (res[name][iso] ||= [null, null])[sx - 1] = sp; };
  for (const sx of [1, 2]) {
    const all = bySex(sx);
    const b1 = fitProfile(all, PS_ALL, 'B'), p1 = fitP(all, PS_ALL), q1 = fitProfile(all, PS_ALL, 'Q'), l1 = fitProfile(all, PS_ALL, 'L'); log(`pooled sex ${sx}`);
    for (const iso of isos) {
      const own = all.filter((s) => s.iso === iso), rest = all.filter((s) => s.iso !== iso);
      put('A', iso, sx, { w: WA, v: null });
      put('B1', iso, sx, b1.sp); put('P1', iso, sx, p1.sp); put('Q1', iso, sx, q1.sp); put('L1', iso, sx, l1.sp);
      put('C1', iso, sx, fitProfile(own, PS_ALL, 'B').sp); put('PC1', iso, sx, fitP(own, PS_ALL).sp); put('PC2', iso, sx, fitP(own, PS_FIT).sp); put('C2', iso, sx, fitProfile(own, PS_FIT, 'B').sp);
      put('B2', iso, sx, fitProfile(rest, PS_FIT, 'B').sp); put('P2', iso, sx, fitP(rest, PS_FIT).sp); put('Q2', iso, sx, fitProfile(rest, PS_FIT, 'Q').sp); put('L2', iso, sx, fitProfile(rest, PS_FIT, 'L').sp);
      log(`${iso} ${sx}`);
    }
  }
  return res;
}

/** Метрика 4: устойчивость при e0 = 50 … 100 по таблице 2025 каждой страны. */
export function stability(s, sp, bk) {
  const out = { n: 0, unreach: 0, monoViol: 0, sBad: 0, ageNonMono: 0, maxJump: 0, firstFail: Infinity };
  let prev = null;
  for (let e0 = 50; e0 <= 100; e0 += 1) {
    out.n++;
    const b = bk ? (bk[Math.min(90, Math.floor(e0 / 10) * 10)] ||= { n: 0, unreach: 0, sBad: 0, ageNonMono: 0, monoViol: 0 }) : null;
    if (b) b.n++;
    const { k, ok } = solveK(s, sp, e0);
    if (!ok) { out.unreach++; if (b) b.unreach++; out.firstFail = Math.min(out.firstFail, e0); prev = null; continue; }
    const sc = schemeAt(s, sp, k, e0); let bad = false;
    if (sc.S.some((x) => !(x >= 0 && x <= 1.001))) { out.sBad++; bad = true; if (b) b.sBad++; }
    for (let a = 4; a < 21; a++) if (!(sc.m[a + 1] > sc.m[a])) { out.ageNonMono++; bad = true; if (b) b.ageNonMono++; break; }
    let j = 0; for (let a = 0; a < 21; a++) j = Math.max(j, Math.abs(Math.log(sc.m[a + 1] / sc.m[a]) - Math.log(s.m0[a + 1] / s.m0[a])));
    out.maxJump = Math.max(out.maxJump, j);
    if (prev && sc.m.some((x, a) => x > prev[a] * (1 + 1e-12))) { out.monoViol++; bad = true; if (b) b.monoViol++; }
    if (bad) out.firstFail = Math.min(out.firstFail, e0);
    prev = sc.m;
  }
  return out;
}

function stage2(rows, out, cmd) {
  const ix = index(rows), series = buildSeries(ix), t0 = Date.now();
  const cp = process.env.PM_SPECS; // необязательный кэш подогнанных весов (JSON), чтобы не подгонять заново
  let specs;
  if (cp && existsSync(cp)) specs = JSON.parse(readFileSync(cp, 'utf8'));
  else { specs = fitAll(series, (m) => process.stderr.write(`${m} ${((Date.now() - t0) / 1000).toFixed(1)}s\n`)); if (cp) writeFileSync(cp, JSON.stringify(specs)); }
  const isos = [...new Set(series.map((s) => s.iso))], pair = (iso) => series.filter((s) => s.iso === iso);
  if (cmd === 'fit') {
    out(['scheme', 'iso', 'sex', 'age', 'w', 'v'].join('\t'));
    for (const sc of ['A', 'B1', 'C1', 'PC1', 'P1', 'Q1', 'L1']) for (const iso of isos) { if (sc !== 'C1' && sc !== 'PC1' && iso !== isos[0]) continue;
      for (const sx of [1, 2]) specs[sc][iso][sx - 1].w.forEach((w, a) => out([sc, sc === 'C1' || sc === 'PC1' ? iso : 'ALL', sx, AGES[a], w.toFixed(3), specs[sc][iso][sx - 1].v ? specs[sc][iso][sx - 1].v[a].toFixed(4) : ''].join('\t'))); }
  } else if (cmd === 'mq') {
    const SC = ['A', 'B1', 'B2', 'C1', 'C2', 'P2', 'PC1', 'PC2', 'L1', 'L2'], E = {};
    for (const sc of SC) E[sc] = series.map((x) => relErrors(x, specs[sc][x.iso][x.sex - 1]));
    const late = [9, 10, 11, 12, 13, 14];
    out(['#summary', 'm: средний модуль отклонения от ООН, %; q: то же для q (группы 0…95–99); полосы по возрасту; w — вес смертей ООН'].join('\t'));
    out(['scheme', 'periods', 'm_all', 'm_0-14', 'm_15-64', 'm_65-84', 'm_85+', 'm_w', 'q_all', 'q_0-14', 'q_15-64', 'q_65-84', 'q_85+', 'q_w'].join('\t'));
    for (const sc of SC) for (const [lab, ps] of [['2025-2100', PS_ALL], ['2070-2100', late]])
      out([sc, lab, ...aggErr(series, E[sc], ps, 'm').map((x) => f2(x)), ...aggErr(series, E[sc], ps, 'q').map((x) => f2(x))].join('\t'));
    out(''); out(['#by_country', 'm_w и q_w по периодам 2025–2100, оба пола (среднее двух рядов)'].join('\t'));
    out(['scheme', 'metric', ...isos].join('\t'));
    for (const sc of SC) for (const kd of ['m', 'q'])
      out([sc, `${kd}_w`, ...isos.map((iso) => { const idx = series.map((x, i) => (x.iso === iso ? i : -1)).filter((i) => i >= 0);
        return f2(idx.reduce((t, i) => t + aggErr([series[i]], [E[sc][i]], PS_ALL, kd)[5], 0) / idx.length); })].join('\t'));
    out(''); out(['#map', 'знаковое отклонение m и q от ООН, %, среднее по полам; столбцы — середины периодов'].join('\t'));
    const mids = [0, 2, 5, 8, 11, 14];
    out(['scheme', 'iso', 'metric', 'age', ...mids.map((p) => 2027.5 + 5 * p)].join('\t'));
    for (const sc of ['A', 'PC1']) for (const iso of isos) for (const kd of ['m', 'q']) {
      const idx = series.map((x, i) => (x.iso === iso ? i : -1)).filter((i) => i >= 0);
      for (let t = 0; t < (kd === 'm' ? 22 : 21); t++)
        out([sc, iso, kd, AGES[t], ...mids.map((p) => f2(100 * idx.reduce((a, i) => a + (kd === 'm' ? E[sc][i].relM[p][t] : E[sc][i].relQ[p][t]), 0) / idx.length, 1))].join('\t'));
    }
  } else if (cmd === 'eval') {
    out(['scheme', 'iso', ...METRIC_COLS].join('\t'));
    for (const sc of ['A', 'B1', 'B2', 'C1', 'C2', 'P2', 'PC1', 'PC2', 'L1', 'L2', 'Q2']) for (const iso of isos)
      out([sc, iso, ...metricRow(metricsCountry(pair(iso), specs[sc][iso])).map((x) => f2(x, 3))].join('\t'));
  } else {
    out(['scheme', 'n', 'unreach', 'monoViol', 'sBad', 'ageNonMono', 'maxJump', 'firstFail'].join('\t'));
    const BK = {};
    for (const sc of ['A', 'B1', 'C1', 'P1', 'PC1', 'Q1', 'L1']) {
      const bk = (BK[sc] = {});
      const t = { n: 0, unreach: 0, monoViol: 0, sBad: 0, ageNonMono: 0, maxJump: 0, firstFail: Infinity };
      for (const iso of isos) pair(iso).forEach((s) => { const r = stability(s, specs[sc][iso][s.sex - 1], bk); for (const k of Object.keys(t)) t[k] = k === 'maxJump' ? Math.max(t[k], r[k]) : k === 'firstFail' ? Math.min(t[k], r[k]) : t[k] + r[k]; });
      out([sc, ...Object.values(t).map((x) => (Number.isFinite(x) ? f2(x, 2) : 'none'))].join('\t'));
    }
    out(''); out(['scheme', 'e0bucket', 'points', 'unreach', 'S_bad', 'ageNonMono', 'monoViol'].join('\t'));
    for (const sc of Object.keys(BK)) for (const b of Object.keys(BK[sc])) out([sc, b, BK[sc][b].n, BK[sc][b].unreach, BK[sc][b].sBad, BK[sc][b].ageNonMono, BK[sc][b].monoViol].join('\t'));
  }
}


/** Знаковая ошибка числа смертей схемы A по полосам возраста в закрытой когорте, % от смертей ООН; показывает компенсацию ошибок по возрастам. */
function bandnet(rows, out) {
  const ser = buildSeries(index(rows)), A = { w: WA, v: null }, B = [[0, 2, '0-14'], [3, 12, '15-64'], [13, 16, '65-84'], [17, 20, '85+']];
  out(['iso', 'periods', ...B.map((b) => `err_${b[2]}%`), 'net%', 'sum_abs%'].join('\t'));
  for (const iso of [...new Set(ser.map((x) => x.iso))]) for (const [lab, ps] of [['2025-2100', PS_ALL], ['2070-2100', [9, 10, 11, 12, 13, 14]]]) {
    const num = B.map(() => 0); let den = 0;
    for (const s of ser.filter((x) => x.iso === iso)) for (const p of ps) {
      const pr = s.per[p], { k } = solveK(s, A, pr.e0t), sc = schemeAt(s, A, k, pr.e0t);
      for (let g = 0; g < 21; g++) { den += pr.N[g] * (1 - pr.S[g]); B.forEach((b, bi) => { if (g >= b[0] && g <= b[1]) num[bi] += pr.N[g] * (pr.S[g] - sc.S[g]); }); }
    }
    const e = num.map((x) => 100 * x / den);
    out([iso, lab, ...e.map((x) => f2(x)), f2(e.reduce((a, b) => a + b, 0)), f2(e.reduce((a, b) => a + Math.abs(b), 0))].join('\t'));
  }
}

/** Главные компоненты матрицы r(t,a) = ln m_a(t)/m_a(2025) по годам 2026–2100 (без центрирования): доли дисперсии и сравнение 1-й компоненты с w~. */
function pca(rows, out) {
  const ix = index(rows);
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
  out(['iso', 'sex', 'ages', 'PC1%', 'PC1+2%', 'PC1+2+3%', 'maxAbs(PC1/ref - w~)'].join('\t'));
  for (const iso of ['CHN', 'DEU', 'FRA', 'GBR', 'IND', 'JPN', 'RUS', 'USA']) for (const sex of [1, 2]) for (const [lab, a0] of [['0-100+', 0], ['15-100+', 4]]) {
    const m0 = ix.get(`79|${iso}|${sex}|2025`), X = [];
    for (let y = 2026; y <= 2100; y++) { const m = ix.get(`79|${iso}|${sex}|${y}`); X.push(m.map((v, a) => (a >= a0 ? Math.log(v / m0[a]) : 0))); }
    const n = 22, C = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => X.reduce((s, r) => s + r[i] * r[j], 0)));
    const tot = C.reduce((s, r, i) => s + r[i], 0), ev = [], vec = [];
    for (let c = 0; c < 3; c++) {
      let v = Array.from({ length: n }, (_, i) => (i >= a0 ? 1 : 0));
      for (let it = 0; it < 500; it++) { const w = C.map((r) => dot(r, v)), nr = Math.sqrt(dot(w, w)); v = w.map((x) => x / nr); }
      const lam = dot(C.map((r) => dot(r, v)), v); ev.push(lam); vec.push(v);
      for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) C[i][j] -= lam * v[i] * v[j];
    }
    const sgn = vec[0].reduce((s, x) => s + x, 0) < 0 ? -1 : 1, pc = vec[0].map((x) => sgn * x), refm = REFIDX.reduce((s, i) => s + pc[i], 0) / REFIDX.length;
    const wt = wnormAt(ix, iso, sex, 2100);
    out([iso, sex, lab, f2(100 * ev[0] / tot, 2), f2(100 * (ev[0] + ev[1]) / tot, 2), f2(100 * (ev[0] + ev[1] + ev[2]) / tot, 2),
      f2(Math.max(...pc.map((x, a) => (a >= Math.max(a0, 4) ? Math.abs(x / refm - wt[a]) : 0))), 2)].join('\t'));
  }
}


/** Локальный (за 5 лет) профиль относительного снижения ln m по корзинам e0: единая ли кривая w(a, e0) у разных стран. */
function local(rows, out) {
  const ix = index(rows), SEL = [0, 1, 3, 5, 7, 9, 12, 14, 16, 17, 18, 19, 20, 21], pts = [];
  for (const iso of ['CHN', 'DEU', 'FRA', 'GBR', 'IND', 'JPN', 'RUS', 'USA']) for (const sex of [1, 2]) for (let y = 2025; y < 2100; y += 5) {
    const a = ix.get(`79|${iso}|${sex}|${y}`), b = ix.get(`79|${iso}|${sex}|${y + 5}`), d = a.map((v, i) => Math.log(b[i] / v));
    const ref = REFIDX.reduce((s, i) => s + d[i], 0) / REFIDX.length;
    pts.push({ iso, sex, e: (ix.get(`61|${iso}|${sex}|${y}`) + ix.get(`61|${iso}|${sex}|${y + 5}`)) / 2, w: d.map((x) => x / ref) });
  }
  out(['e0bin', 'n', 'nCountries', 'stat', ...SEL.map((i) => `a${AGES[i]}`)].join('\t'));
  for (const lo of [65, 70, 75, 80, 85, 90]) {
    const bin = pts.filter((p) => p.e >= lo && p.e < lo + 5); if (!bin.length) continue;
    const nc = new Set(bin.map((p) => p.iso)).size;
    for (const [st, f] of [['median', (v) => quant(v, 0.5)], ['min', (v) => Math.min(...v)], ['max', (v) => Math.max(...v)]])
      out([`${lo}-${lo + 5}`, bin.length, nc, st, ...SEL.map((i) => f2(f(bin.map((p) => p.w[i]))))].join('\t'));
  }
}


/** Сравнение выгрузки основной модели (JSON одной страны) с ООН. */
function compare(rows, out, jsonPath) {
  const M = JSON.parse(readFileSync(jsonPath, 'utf8')), iso = M.country.iso3, ix = index(rows), ser = buildSeries(ix).filter((s) => s.iso === iso), A = { w: WA, v: null };
  const sum = (arr, g0) => arr.slice(g0).reduce((a, b) => a + b, 0), d = (a, b) => (100 * (a - b) / b).toFixed(2);
  out(['period', 'popModel', 'popUN', 'dPop%', 'd0-14%', 'd15-64%', 'd65+%', 'd85+%', 'd95+%', 'd100+%', 'deathsModel', 'deathsUNest', 'dDeaths%', 'kM_model', 'kM_A', 'kF_model', 'kF_A'].join('\t'));
  M.periods.forEach((pr, j) => {
    const y = pr.year_end, un = [1, 2].map((sx) => ix.get(`46|${iso}|${sx}|${y}`)), mod = [pr.pyramid_end.m, pr.pyramid_end.f];
    const both = (f) => [0, 1].reduce((a, i) => a + f(mod[i]), 0), bothU = (f) => [0, 1].reduce((a, i) => a + f(un[i]), 0);
    const pm = both((a) => sum(a, 0)), pu = bothU((a) => sum(a, 0));
    const band = (g0, g1) => d(both((a) => a.slice(g0, g1).reduce((x, z) => x + z, 0)), bothU((a) => a.slice(g0, g1).reduce((x, z) => x + z, 0)));
    const dUN = 5 * ser.reduce((a, s) => a + s.per[j].Dp.reduce((x, z) => x + z, 0), 0);
    const kk = (sx, tg) => Math.exp(solveK(ser.find((s) => s.sex === sx), A, tg).k);
    out([pr.label, Math.round(pm), Math.round(pu), d(pm, pu), band(0, 3), band(3, 13), d(both((a) => sum(a, 13)), bothU((a) => sum(a, 13))), d(both((a) => sum(a, 17)), bothU((a) => sum(a, 17))),
      d(both((a) => sum(a, 19)), bothU((a) => sum(a, 19))), d(both((a) => sum(a, 20)), bothU((a) => sum(a, 20))), Math.round(pr.deaths.total), Math.round(dUN), d(pr.deaths.total, dUN),
      pr.drivers.k_m.toFixed(4), kk(1, pr.drivers.e0_m).toFixed(4), pr.drivers.k_f.toFixed(4), kk(2, pr.drivers.e0_f).toFixed(4)].join('\t'));
  });
}

/** Знаковая ошибка смертей схемы A по полосам возраста в населении ООН: вес — смерти по населению ООН и m ООН. */
function bandpop(rows, out) {
  const ser = buildSeries(index(rows)), A = { w: WA, v: null }, B = [[0, 3, '0-14'], [4, 13, '15-64'], [14, 17, '65-84'], [18, 21, '85+']];
  out(['iso', 'periods', ...B.map((b) => `err_${b[2]}%`), 'net%', 'sum_abs%'].join('\t'));
  for (const iso of [...new Set(ser.map((x) => x.iso))]) for (const [lab, ps] of [['2025-2100', PS_ALL], ['2070-2100', [9, 10, 11, 12, 13, 14]]]) {
    const num = B.map(() => 0); let den = 0;
    for (const s of ser.filter((x) => x.iso === iso)) { const E = relErrors(s, A); for (const p of ps) s.per[p].Dp.forEach((D, t) => { den += D; B.forEach((b, bi) => { if (t >= b[0] && t <= b[1]) num[bi] += D * E.relM[p][t]; }); }); }
    const e = num.map((x) => 100 * x / den);
    out([iso, lab, ...e.map((x) => f2(x)), f2(e.reduce((a, b) => a + b, 0)), f2(e.reduce((a, b) => a + Math.abs(b), 0))].join('\t'));
  }
}


// ---- этап A: история ----
export const HIST_END = 2023; // последний год оценок ООН (допущение: 2024 и позже — прогноз)
const med = (a) => { const b = a.slice().sort((x, y) => x - y), n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; };
/** Годы-шоки одного ряда e0: |Δe0_t − медиана Δe0 соседей ±5 лет (без t)| > max(3·1,4826·MAD, 0,5 года). COVID 2020–2022 всегда. */
export function shockYears(years, e0) {
  const d = new Map(); for (let i = 1; i < years.length; i++) d.set(years[i], e0[i] - e0[i - 1]);
  const flag = [];
  for (const t of years) {
    if (t > HIST_END) continue;
    if (t >= 2020 && t <= 2022) { flag.push(t); continue; }
    const first = t === years[0], own = first ? d.get(t + 1) : d.get(t); // первый год: сравниваем скачок к следующему году
    const nb = []; for (let k = -5; k <= 6; k++) { const u = first ? t + 1 + k : t + k; if (k && d.has(u) && !(first && k < 1)) nb.push(d.get(u)); }
    if (!nb.length) continue;
    const m = med(nb), mad = med(nb.map((x) => Math.abs(x - m))), thr = Math.max(3 * 1.4826 * mad, 0.5);
    if (Math.abs(own - m) > thr) flag.push(t);
  }
  return flag;
}
function histSeries(rows) {
  const ix = index(rows), K = keysOf(rows), out = [];
  for (const iso of K.iso) for (const sex of K.sex) {
    const years = K.t.filter((t) => ix.has(`61|${iso}|${sex}|${t}`)), e0 = years.map((t) => ix.get(`61|${iso}|${sex}|${t}`));
    out.push({ iso, sex, years, e0, flag: shockYears(years, e0) });
  }
  return out;
}
function hist(rows, out) {
  out(['iso', 'sex', 'years', 'e0min', 'yearMin', 'e0max(<=2023)', 'yearMax', 'e0_1950', 'e0_2023', 'nShock', 'shockYears'].join('\t'));
  for (const h of histSeries(rows)) {
    const idx = h.years.map((t, i) => i).filter((i) => h.years[i] <= HIST_END);
    const imin = idx.reduce((a, i) => (h.e0[i] < h.e0[a] ? i : a), idx[0]), imax = idx.reduce((a, i) => (h.e0[i] > h.e0[a] ? i : a), idx[0]);
    const f = (t) => h.e0[h.years.indexOf(t)];
    out([h.iso, h.sex, rng(h.years), h.e0[imin].toFixed(1), h.years[imin], h.e0[imax].toFixed(1), h.years[imax], f(1950).toFixed(1), f(HIST_END).toFixed(1), h.flag.length, h.flag.join(',')].join('\t'));
  }
}
function hbins(rows, out) {
  const H = histSeries(rows), bins = []; for (let b = 25; b < 100; b += 5) bins.push(b);
  out(['bin', 'M_points', 'M_countries', 'F_points', 'F_countries', 'M_points_incl_shocks', 'F_points_incl_shocks'].join('\t'));
  for (const b of bins) {
    const r = [1, 2].map((sx) => { const pts = [], all = []; for (const h of H.filter((x) => x.sex === sx)) h.years.forEach((t, i) => { if (t <= HIST_END && h.e0[i] >= b && h.e0[i] < b + 5) { all.push(h.iso); if (!h.flag.includes(t)) pts.push(h.iso); } }); return [pts.length, new Set(pts).size, all.length]; });
    out([`${b}-${b + 5}`, r[0][0], r[0][1], r[1][0], r[1][1], r[0][2], r[1][2]].join('\t'));
  }
}

/** Эпизоды падения e0: от пика до минимума, пока e0 не вернётся к пику. */
function drops(rows, out, thr = 1) {
  thr = +thr || 1;
  out(['iso', 'sex', 'peakYear', 'peakE0', 'troughYear', 'troughE0', 'drop', 'recoveryYear'].join('\t'));
  const res = [];
  for (const h of histSeries(rows)) {
    const idx = h.years.map((t, i) => i).filter((i) => h.years[i] <= HIST_END);
    let pk = idx[0], tr = null;
    const close = (rec) => { if (tr !== null && h.e0[pk] - h.e0[tr] >= thr) res.push({ h, pk, tr, rec, d: h.e0[pk] - h.e0[tr] }); tr = null; };
    for (const i of idx.slice(1)) {
      if (h.e0[i] >= h.e0[pk]) { close(h.years[i]); pk = i; }
      else if (tr === null || h.e0[i] < h.e0[tr]) tr = i;
    }
    close('не восстановилась');
  }
  res.sort((a, b) => b.d - a.d).forEach((r) => out([r.h.iso, r.h.sex, r.h.years[r.pk], r.h.e0[r.pk].toFixed(1), r.h.years[r.tr], r.h.e0[r.tr].toFixed(1), r.d.toFixed(1), r.rec].join('\t')));
}

// ---- этап B: профили улучшения по окнам ----
/** Окна [s, s+W], концы 2019, 2019−5, …; y_a = −Δln m_a / Δe0; только Δe0 >= 1 и без помеченных лет внутри окна (excl='any'|'none'). */
export function histWindows(rows, W = 10, excl = 'any') {
  W = +W || 10;
  const ix = index(rows), H = histSeries(rows), out = [];
  for (const h of H) for (let e = 2019; e - W >= 1950; e -= 5) {
    const s0 = e - W;
    if (excl === 'any' && h.flag.some((t) => t >= s0 && t <= e)) continue;
    const m0 = ix.get(`79|${h.iso}|${h.sex}|${s0}`), m1 = ix.get(`79|${h.iso}|${h.sex}|${e}`), e0a = ix.get(`61|${h.iso}|${h.sex}|${s0}`), e0b = ix.get(`61|${h.iso}|${h.sex}|${e}`);
    const de = e0b - e0a; if (de < 1) continue;
    out.push({ iso: h.iso, sex: h.sex, s: s0, e, lm0: m0.map(Math.log), lm1: m1.map(Math.log), e0mid: (e0a + e0b) / 2, ymid: (s0 + e) / 2, de, y: m0.map((v, a) => -Math.log(m1[a] / v) / de) });
  }
  return out;
}
const AGE_LAB = ['0', '1-4', '5', '10', '15', '20', '25', '30', '35', '40', '45', '50', '55', '60', '65', '70', '75', '80', '85', '90', '95', '100+'];
function wloc(rows, out, W, excl) {
  const Wd = histWindows(rows, W, excl), sel = [0, 1, 3, 5, 8, 11, 14, 16, 17, 18, 19, 20, 21];
  out(['sex', 'e0bin', 'windows', 'countries', 'stat', ...sel.map((i) => AGE_LAB[i])].join('\t'));
  for (const sx of [1, 2]) for (let b = 35; b < 90; b += 5) {
    const w = Wd.filter((x) => x.sex === sx && x.e0mid >= b && x.e0mid < b + 5).map((x) => ({ ...x, n: x.y.slice(4, 14).reduce((p, q) => p + q, 0) / 10 })).filter((x) => x.n >= 0.01);
    if (w.length < 3) continue;
    const by = new Map(); for (const x of w) { if (!by.has(x.iso)) by.set(x.iso, []); by.get(x.iso).push(x.y.map((v) => v / x.n)); }
    const cm = [...by.values()].map((vs) => sel.map((i) => quant(vs.map((v) => v[i]), 0.5))); // медиана по окнам внутри страны
    for (const [lab, q] of [['median', 0.5], ['q25', 0.25], ['q75', 0.75]]) out([sx, `${b}-${b + 5}`, w.length, by.size, lab, ...sel.map((_, k) => quant(cm.map((c) => c[k]), q).toFixed(2))].join('\t'));
  }
}
/** Собственные пары симметричной матрицы (Якоби). */
function jacobi(A0) {
  const n = A0.length, A = A0.map((r) => r.slice()), V = A0.map((_, i) => A0.map((__, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0; for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) off += A[i][j] ** 2;
    if (off < 1e-22) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
      if (Math.abs(A[p][q]) < 1e-30) continue;
      const th = (A[q][q] - A[p][p]) / (2 * A[p][q]), t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1)), c = 1 / Math.sqrt(t * t + 1), sn = t * c;
      for (let k = 0; k < n; k++) { const x = A[k][p], y = A[k][q]; A[k][p] = c * x - sn * y; A[k][q] = sn * x + c * y; }
      for (let k = 0; k < n; k++) { const x = A[p][k], y = A[q][k]; A[p][k] = c * x - sn * y; A[q][k] = sn * x + c * y; }
      for (let k = 0; k < n; k++) { const x = V[k][p], y = V[k][q]; V[k][p] = c * x - sn * y; V[k][q] = sn * x + c * y; }
    }
  }
  const idx = A.map((_, i) => i).sort((a, b) => A[b][b] - A[a][a]);
  return { val: idx.map((i) => A[i][i]), vec: idx.map((i) => A.map((_, k) => V[k][i])) };
}
const corr = (a, b) => { const n = a.length, ma = a.reduce((p, q) => p + q, 0) / n, mb = b.reduce((p, q) => p + q, 0) / n; let sab = 0, saa = 0, sbb = 0; for (let i = 0; i < n; i++) { sab += (a[i] - ma) * (b[i] - mb); saa += (a[i] - ma) ** 2; sbb += (b[i] - mb) ** 2; } return sab / Math.sqrt(saa * sbb); };
function pcaw(rows, out, W, excl) {
  const Wd = histWindows(rows, W, excl);
  for (const [lab, set] of [['M', Wd.filter((x) => x.sex === 1)], ['F', Wd.filter((x) => x.sex === 2)], ['M+F', Wd]]) {
    const C = Array.from({ length: 22 }, () => new Array(22).fill(0)); let tot = 0;
    for (const x of set) for (let i = 0; i < 22; i++) { tot += x.y[i] ** 2; for (let j = 0; j < 22; j++) C[i][j] += x.y[i] * x.y[j]; }
    const E = jacobi(C), cum = []; let c = 0; E.val.slice(0, 5).forEach((v) => { c += v / tot; cum.push((100 * c).toFixed(1)); });
    out(`# ${lab}: окон ${set.length}, стран ${new Set(set.map((x) => x.iso)).size}; накопленная доля суммы квадратов PC1..PC5, %: ${cum.join(' ')}`);
    out(['comp', 'share%', 'corr_e0', 'corr_year', ...AGE_LAB].join('\t'));
    for (let k = 0; k < 3; k++) {
      let v = E.vec[k]; if (v.slice(4, 14).reduce((p, q) => p + q, 0) < 0) v = v.map((z) => -z);
      const sc = set.map((x) => x.y.reduce((p, q, i) => p + q * v[i], 0));
      out([`PC${k + 1}`, (100 * E.val[k] / tot).toFixed(1), corr(sc, set.map((x) => x.e0mid)).toFixed(2), corr(sc, set.map((x) => x.ymid)).toFixed(2), ...v.map((z) => z.toFixed(2))].join('\t'));
    }
  }
}
function spl(x, knots) { return [1, x, ...knots.map((k) => Math.max(0, x - k))]; }
function ridgeFit(X, Y, lam = 1e-6) {
  const p = X[0].length, A = Array.from({ length: p }, () => new Array(p).fill(0)), B = Array.from({ length: p }, () => new Array(Y[0].length).fill(0));
  X.forEach((r, n) => { for (let i = 0; i < p; i++) { for (let j = 0; j < p; j++) A[i][j] += r[i] * r[j]; for (let k = 0; k < Y[n].length; k++) B[i][k] += r[i] * Y[n][k]; } });
  for (let i = 0; i < p; i++) A[i][i] += lam * (1 + A[i][i]);
  for (let i = 0; i < p; i++) { let mx = i; for (let r = i + 1; r < p; r++) if (Math.abs(A[r][i]) > Math.abs(A[mx][i])) mx = r; [A[i], A[mx]] = [A[mx], A[i]]; [B[i], B[mx]] = [B[mx], B[i]];
    for (let r = i + 1; r < p; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < p; c++) A[r][c] -= f * A[i][c]; for (let c = 0; c < B[0].length; c++) B[r][c] -= f * B[i][c]; } }
  const Co = Array.from({ length: p }, () => new Array(B[0].length).fill(0));
  for (let i = p - 1; i >= 0; i--) for (let c = 0; c < B[0].length; c++) { let v = B[i][c]; for (let j = i + 1; j < p; j++) v -= A[i][j] * Co[j][c]; Co[i][c] = v / A[i][i]; }
  return Co;
}
const predict = (X, Co) => X.map((r) => Co[0].map((_, c) => r.reduce((p, v, i) => p + v * Co[i][c], 0)));
const BANDS_B = [['0-4', 0, 1], ['5-14', 2, 3], ['15-64', 4, 13], ['65-84', 14, 17], ['85+', 18, 21], ['все', 0, 21]];
function attrib(rows, out, W, excl) {
  const Wd = histWindows(rows, W, excl), isos = [...new Set(Wd.map((x) => x.iso))].sort();
  const KE = [45, 55, 65, 75, 85], KY = [1975, 1990, 2005];
  const design = (x, model) => { let r = spl(x.e0mid, KE); if (model >= 2) r = r.concat(spl(x.ymid, KY).slice(1)); if (model >= 3) r = r.concat(isos.slice(1).map((c) => (x.iso === c ? 1 : 0))); return r; };
  const MODELS = [['M0 только среднее', 0], ['M1 e0', 1], ['M2 e0 и год', 2]], MODELS_C = [['M3 e0 и страна', 3], ['M4 e0, год, страна', 4]];
  const design4 = (x) => design(x, 3).concat(spl(x.ymid, KY).slice(1)), D = (x, m) => (m === 4 ? design4(x) : m === 0 ? [1] : design(x, m));
  const fitPred = (tr, te, m) => { const res = []; for (const sx of [1, 2]) { const a = tr.filter((x) => x.sex === sx), b = te.filter((x) => x.sex === sx); if (!b.length) continue; const Co = ridgeFit(a.map((x) => D(x, m)), a.map((x) => x.y)); const P = predict(b.map((x) => D(x, m)), Co); b.forEach((x, i) => res.push({ x, p: P[i] })); } return res; };
  const score = (res, base) => { // средняя по возрастам доля необъяснённой суммы квадратов относительно M0 той же выборки
    const sse = (rs) => { const s = new Array(22).fill(0); rs.forEach((r) => r.p.forEach((p, i) => { s[i] += (r.x.y[i] - p) ** 2; })); return s; };
    const a = sse(res), b = sse(base); return BANDS_B.map(([, lo, hi]) => { let t = 0, n = 0; for (let i = lo; i <= hi; i++) { t += a[i] / b[i]; n++; } return (t / n).toFixed(2); }); };
  out(`# окон ${Wd.length} (W=${W || 10}), стран ${isos.length}; значение = средняя по возрастам доля необъяснённой суммы квадратов относительно M0 (меньше = лучше)`);
  out(['проверка', 'модель', ...BANDS_B.map((b) => b[0])].join('\t'));
  const base0 = fitPred(Wd, Wd, 0);
  for (const [nm, m] of [...MODELS, ...MODELS_C]) out(['в выборке', nm, ...score(fitPred(Wd, Wd, m), base0)].join('\t'));
  for (const [nm, m] of MODELS) { const res = [], bs = []; for (const c of isos) { const tr = Wd.filter((x) => x.iso !== c), te = Wd.filter((x) => x.iso === c); res.push(...fitPred(tr, te, m)); bs.push(...fitPred(tr, te, 0)); } out(['страна вне выборки', nm, ...score(res, bs)].join('\t')); }
  const tr = Wd.filter((x) => x.e <= 1999), te = Wd.filter((x) => x.s >= 1999), bt = fitPred(tr, te, 0);
  out(`# время вне выборки: подгонка окон с концом ≤1999 (${tr.length}), оценка окон с началом ≥1999 (${te.length})`);
  for (const [nm, m] of [...MODELS, ...MODELS_C]) out(['время вне выборки', nm, ...score(fitPred(tr, te, m), bt)].join('\t'));
}

// ---- этап B, шаг 3 ----
const KE_B = [45, 55, 65, 75, 85];
const bandMean = (v, lo, hi) => { let t = 0; for (let i = lo; i <= hi; i++) t += v[i]; return t / (hi - lo + 1); };
function fitM1(Wd) { const f = {}; for (const sx of [1, 2]) { const a = Wd.filter((x) => x.sex === sx); f[sx] = ridgeFit(a.map((x) => spl(x.e0mid, KE_B)), a.map((x) => x.y)); } return f; }
const predM1 = (f, x, d = 0) => predict([spl(x.e0mid + d, KE_B)], f[x.sex])[0];
function devs(rows, out, W) {
  const Wa = histWindows(rows, W), Wn = histWindows(rows, W, 'none'), f = fitM1(Wa);
  // 1. самые большие необъяснённые окна (с шоками): D-пространство = остаток · Δe0 (log-пункты)
  const inA = new Set(Wa.map((x) => `${x.iso}|${x.sex}|${x.s}`));
  const R = Wn.map((x) => { const p = predM1(f, x), r = x.y.map((v, i) => (v - p[i]) * x.de); return { x, r, rms: Math.sqrt(r.reduce((a, b) => a + b * b, 0) / 22), shockFree: inA.has(`${x.iso}|${x.sex}|${x.s}`) }; }).sort((a, b) => b.rms - a.rms);
  out('# 1. окна с наибольшим необъяснённым изменением ln m (остаток после M1 × Δe0, log-пункты); средние по полосам; "в выборке" = окно без помеченных лет');
  out(['iso', 'sex', 'окно', 'dE0', 'e0mid', 'rms', '0-4', '5-14', '15-64', '65-84', '85+', 'в_выборке'].join('\t'));
  R.slice(0, 25).forEach(({ x, r, rms, shockFree }) => out([x.iso, x.sex, `${x.s}-${x.e}`, x.de.toFixed(1), x.e0mid.toFixed(0), rms.toFixed(2), ...BANDS_B.slice(0, 5).map(([, lo, hi]) => bandMean(r, lo, hi).toFixed(2)), shockFree ? 'да' : 'нет'].join('\t')));
  const nsf = R.filter((z) => !z.shockFree).length, top = R.slice(0, 50);
  out(`# среди 50 самых больших: окон с помеченными годами ${top.filter((z) => !z.shockFree).length} (всего таких окон ${nsf} из ${R.length})`);
  // 2. устойчивость отклонений страны: две половины окон (чётные и нечётные по времени)
  const resid = (x) => { const p = predM1(f, x); return x.y.map((v, i) => v - p[i]); };
  const grp = new Map(); for (const x of Wa) { const k = `${x.iso}|${x.sex}`; if (!grp.has(k)) grp.set(k, []); grp.get(k).push(x); }
  const mean = (a) => a[0].map((_, i) => a.reduce((s2, v) => s2 + v[i], 0) / a.length), pairs = [];
  for (const g of grp.values()) { g.sort((a, b) => a.s - b.s); const A = g.filter((_, i) => i % 2 === 0), B = g.filter((_, i) => i % 2 === 1); if (A.length >= 2 && B.length >= 2) pairs.push([mean(A.map(resid)), mean(B.map(resid))]); }
  out(`# 2. устойчивость остатка страны: страна·пол с не менее чем двумя окнами в каждой половине: ${pairs.length}`);
  out(['полоса', 'корреляция половин', 'доля дисперсии остатка, постоянной в стране (2·corr/(1+corr))'].join('\t'));
  for (const [nm, lo, hi] of BANDS_B) { const a = [], b = []; pairs.forEach(([ra, rb]) => { a.push(bandMean(ra, lo, hi)); b.push(bandMean(rb, lo, hi)); }); const c = corr(a, b); out([nm, c.toFixed(2), (2 * c / (1 + c)).toFixed(2)].join('\t')); }
  // 3. сдвиг страны по e0 против постоянной добавки: параметры по одной половине, проверка по другой
  out('# 3. проверка на другой половине окон страны: доля необъяснённой суммы квадратов относительно M1 без поправок (меньше 1 = поправка помогает)');
  out(['поправка', ...BANDS_B.map((b) => b[0])].join('\t'));
  const cum = { shift: new Array(22).fill(0), add: new Array(22).fill(0), base: new Array(22).fill(0) }, deltas = [];
  const sse = (arr, fn) => { const s2 = new Array(22).fill(0); arr.forEach((x) => { const p = fn(x); x.y.forEach((v, i) => { s2[i] += (v - p[i]) ** 2; }); }); return s2; };
  const byIso = new Map(); for (const x of Wa) { if (!byIso.has(x.iso)) byIso.set(x.iso, []); byIso.get(x.iso).push(x); }
  for (const [iso, ws] of byIso) { ws.sort((a, b) => a.s - b.s || a.sex - b.sex); const A = ws.filter((_, i) => i % 2 === 0), B = ws.filter((_, i) => i % 2 === 1); if (A.length < 3 || !B.length) continue;
    let best = 0, bv = Infinity; for (let d = -20; d <= 20; d++) { const v = sse(A, (x) => predM1(f, x, d)).reduce((p, q) => p + q, 0); if (v < bv) { bv = v; best = d; } }
    deltas.push([iso, best]);
    const add = mean(A.map(resid)), sh = sse(B, (x) => predM1(f, x, best)), ad = sse(B, (x) => predM1(f, x).map((p, i) => p + add[i])), bs = sse(B, (x) => predM1(f, x));
    for (let i = 0; i < 22; i++) { cum.shift[i] += sh[i]; cum.add[i] += ad[i]; cum.base[i] += bs[i]; } }
  const band = (a, b) => BANDS_B.map(([, lo, hi]) => { let t = 0; for (let i = lo; i <= hi; i++) t += a[i] / b[i]; return (t / (hi - lo + 1)).toFixed(2); });
  out(['сдвиг страны по e0 (1 параметр)', ...band(cum.shift, cum.base)].join('\t'));
  out(['добавка страны (22 числа)', ...band(cum.add, cum.base)].join('\t'));
  // 4. эпоха при том же e0: медиана отношения улучшения в полосе к улучшению в 15-64 (по окнам; пол отдельно)
  out('# 4. эпоха при том же e0: медиана отношения среднего улучшения в полосе к улучшению в 15-64, окна по середине окна; n = число окон');
  out(['пол', 'e0', 'эпоха (середина окна)', 'n', '0-4', '65-84', '85+'].join('\t'));
  const eras = [['до 1985', 0, 1985], ['1985-2000', 1985, 2000], ['после 2000', 2000, 3000]];
  for (const sx of [1, 2]) for (const [l0, l1] of [[55, 65], [65, 75], [75, 85]]) for (const [en, a0, a1] of eras) {
    const w = Wa.filter((x) => x.sex === sx && x.e0mid >= l0 && x.e0mid < l1 && x.ymid >= a0 && x.ymid < a1); if (w.length < 5) { out([sx === 1 ? 'м' : 'ж', `${l0}-${l1}`, en, w.length, '', '', ''].join('\t')); continue; }
    const rt = (lo, hi) => med(w.map((x) => bandMean(x.y, lo, hi) / bandMean(x.y, 4, 13)).filter(Number.isFinite)).toFixed(2);
    out([sx === 1 ? 'м' : 'ж', `${l0}-${l1}`, en, w.length, rt(0, 1), rt(14, 17), rt(18, 21)].join('\t')); }
  out(`# сдвиги e0 по странам (лет, по первой половине окон; плюс = страна ведёт себя как при более высокой e0): ${deltas.map(([c, d]) => `${c} ${d > 0 ? '+' : ''}${d}`).join(', ')}`);
}
/** Граница: 10-й процентиль ln m по странам для пола, года и возраста. */
function frontierOf(rows) {
  const ix = index(rows), K = keysOf(rows), F = new Map();
  for (const sx of K.sex) for (const t of K.t) { const arr = K.iso.map((c) => ix.get(`79|${c}|${sx}|${t}`)).filter(Boolean); F.set(`${sx}|${t}`, Array.from({ length: 22 }, (_, a) => quant(arr.map((m) => Math.log(m[a])), 0.1))); }
  return F;
}
function h4(rows, out, W) {
  const Wd = histWindows(rows, W), F = frontierOf(rows), isos = [...new Set(Wd.map((x) => x.iso))].sort();
  for (const x of Wd) { const f0 = F.get(`${x.sex}|${x.s}`), f1 = F.get(`${x.sex}|${x.e}`); x.gap = x.lm0.map((v, i) => v - f0[i]); x.fs = f0.map((v, i) => v - f1[i]); }
  const MOD = [
    ['M1 e0', (x) => spl(x.e0mid, KE_B)],
    ['H4a отрыв от границы', (x, a) => [1, 1 / x.de, x.gap[a] / x.de]],
    ['H4b отрыв и сдвиг границы', (x, a) => [1, 1 / x.de, x.gap[a] / x.de, x.fs[a] / x.de]],
    ['M1 и отрыв', (x, a) => spl(x.e0mid, KE_B).concat([x.gap[a] / x.de])],
    ['M1, отрыв и сдвиг границы', (x, a) => spl(x.e0mid, KE_B).concat([x.gap[a] / x.de, x.fs[a] / x.de])]];
  const fitPredAge = (tr, te, feat) => { const res = new Map(); te.forEach((x) => res.set(x, new Array(22))); for (const sx of [1, 2]) { const a = tr.filter((x) => x.sex === sx), b = te.filter((x) => x.sex === sx); if (!b.length) continue; for (let i = 0; i < 22; i++) { const Co = ridgeFit(a.map((x) => feat(x, i)), a.map((x) => [x.y[i]]), 1e-4); b.forEach((x) => { res.get(x)[i] = feat(x, i).reduce((p, v, k) => p + v * Co[k][0], 0); }); } } return res; };
  const base = (tr, te) => fitPredAge(tr, te, () => [1]);
  const score = (P, B) => { const s1 = new Array(22).fill(0), s0 = new Array(22).fill(0); for (const [x, p] of P) x.y.forEach((v, i) => { s1[i] += (v - p[i]) ** 2; s0[i] += (v - B.get(x)[i]) ** 2; }); return BANDS_B.map(([, lo, hi]) => { let t = 0; for (let i = lo; i <= hi; i++) t += s1[i] / s0[i]; return (t / (hi - lo + 1)).toFixed(2); }); };
  const merge = (a, b) => { for (const [k, v] of b) a.set(k, v); return a; };
  out(`# окон ${Wd.length}; доля необъяснённой суммы квадратов относительно среднего профиля (меньше = лучше); граница = 10-й процентиль ln m по 38 странам`);
  out(['проверка', 'модель', ...BANDS_B.map((b) => b[0])].join('\t'));
  const b0 = base(Wd, Wd);
  for (const [nm, ft] of MOD) out(['в выборке', nm, ...score(fitPredAge(Wd, Wd, ft), b0)].join('\t'));
  for (const [nm, ft] of MOD) { const P = new Map(), B = new Map(); for (const c of isos) { const tr = Wd.filter((x) => x.iso !== c), te = Wd.filter((x) => x.iso === c); merge(P, fitPredAge(tr, te, ft)); merge(B, base(tr, te)); } out(['страна вне выборки', nm, ...score(P, B)].join('\t')); }
  const tr = Wd.filter((x) => x.e <= 1999), te = Wd.filter((x) => x.s >= 1999), bt = base(tr, te);
  out(`# время вне выборки: подгонка ${tr.length} окон (конец ≤1999), оценка ${te.length} окон (начало ≥1999)`);
  for (const [nm, ft] of MOD) out(['время вне выборки', nm, ...score(fitPredAge(tr, te, ft), bt)].join('\t'));
}

export function runCli(args, out = console.log) {
  if (!args || args.length === 0) return;
  const [file, cmd, ...rest] = args;
  if (!cmd || !(cmd in COMMANDS)) {
    out('command\tdescription');
    for (const [k, v] of Object.entries(COMMANDS)) out(`${k}\t${v}`);
    return;
  }
  const rows = loadData(file);
  if (cmd === 'survey') survey(rows, out);
  else if (cmd === 'ages') ages(rows, out, rest[0]);
  else if (cmd === 'e0check') e0check(rows, out);
  else if (cmd === 'ranges') ranges(rows, out);
  else if (cmd === 'kinks') kinks(rows, out);
  else if (cmd === 'levels') { const ser = buildSeries(index(rows)); out(['iso', ...Object.keys(GRP).flatMap((g) => [2050, 2075, 2100].map((y) => `${g}+_${y}`))].join('\t'));
    for (const iso of [...new Set(ser.map((x) => x.iso))]) { const ss = ser.filter((x) => x.iso === iso);
      out([iso, ...Object.keys(GRP).flatMap((g) => [10, 15, 15].map((_, k) => [5, 10, 15][k]).map((p) => Math.round(ss.reduce((t, x) => t + x.N[p].slice(GRP[g]).reduce((a, b) => a + b, 0), 0))))].join('\t')); } }
  else if (cmd === 'bandnet') bandnet(rows, out);
  else if (cmd === 'hist') hist(rows, out);
  else if (cmd === 'hbins') hbins(rows, out);
  else if (cmd === 'devs') devs(rows, out, rest[0]);
  else if (cmd === 'h4') h4(rows, out, rest[0]);
  else if (cmd === 'wloc') wloc(rows, out, rest[0], rest[1]);
  else if (cmd === 'pcaw') pcaw(rows, out, rest[0], rest[1]);
  else if (cmd === 'attrib') attrib(rows, out, rest[0], rest[1]);
  else if (cmd === 'drops') drops(rows, out, rest[0]);
  else if (cmd === 'compare') compare(rows, out, rest[0]);
  else if (cmd === 'bandpop') bandpop(rows, out);
  else if (cmd === 'local') local(rows, out);
  else if (cmd === 'pca') pca(rows, out);
  else if (cmd === 'fit' || cmd === 'eval' || cmd === 'stab' || cmd === 'mq') stage2(rows, out, cmd);
  else if (cmd === 'wnorm') wnorm(rows, out, rest[0], rest[1]);
  else if (cmd === 'wstat') wstat(rows, out, rest[0]);
  else if (cmd === 'rises') rises(rows, out);
  else if (cmd === 'wdrift') wdrift(rows, out, rest[0], rest[1], rest[2]);
  else if (cmd === 'rho') rho(rows, out, rest[0], rest[1]);
  else if (cmd === 'rhot') rhot(rows, out, rest[0], rest[1], rest[2]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runCli(process.argv.slice(2));
