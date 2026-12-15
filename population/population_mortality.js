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
const clone = (sp) => ({ w: sp.w.slice(), v: sp.v ? sp.v.slice() : null });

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
    const s = { iso, sex, m0, q0, neff, pop0: ix.get(`46|${iso}|${sex}|2025`), per: [] };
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

const expo = (sp, k) => sp.w.map((x, a) => x * k + (sp.v ? sp.v[a] * k * k : 0));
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
  const f = (k) => e0Of(s, expo(sp, k)) - tgt;
  if (f(lo) < 0) return { k: lo, ok: false };
  if (f(hi) > 0) return { k: hi, ok: false };
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (f(mid) > 0) lo = mid; else hi = mid; }
  return { k: (lo + hi) / 2, ok: true };
}
/** Таблица схемы для периода: m', q' = 1 − exp(−n_eff·m'), L, S, e(65), e(80). */
export function schemeAt(s, sp, k) {
  const E = expo(sp, k), m = s.m0.map((v, a) => v * Math.exp(E[a])), q = qFrom(s.neff, m), tab = lifeTable(m, q);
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
      const { k, ok } = solveK(s, sp, s.per[p].e0t), E = expo(sp, k), w = wts[si][p], r = s.per[p].r;
      for (let t = 0; t < 22; t++) tot += w[t] * Math.abs(E[t] - r[t]);
      if (!ok) tot += 1;
    } });
    return tot / sl.length;
  };
}
function irls(r, k, W) { // min Σ W|r − w k − v k²|
  let w = 0, v = 0;
  for (let it = 0; it < 30; it++) {
    let a11 = 1e-9, a12 = 0, a22 = 1e-9, b1 = 0, b2 = 0;
    for (let i = 0; i < r.length; i++) {
      const u = W[i] / Math.max(Math.abs(r[i] - w * k[i] - v * k[i] * k[i]), 1e-4), x1 = k[i], x2 = k[i] * k[i];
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
  let sp = { w: WA.slice(), v: kind === 'Q' ? Array(22).fill(0) : null };
  if (kind === 'Q') sp = { w: fitProfile(sl, ps, 'B').sp.w.slice(), v: Array(22).fill(0) }; // старт Q — решение B
  let best = obj(sp), bs = clone(sp);
  for (let it = 0; it < 40; it++) {
    const ks = sl.map((s) => ps.map((p) => solveK(s, sp, s.per[p].e0t).k)), nw = sp.w.slice(), nv = sp.v ? sp.v.slice() : null;
    for (let a = 0; a < 22; a++) {
      const r = [], k = [], W = [];
      sl.forEach((s, si) => ps.forEach((p, pi) => { const kk = ks[si][pi], ww = wts[si][p][a]; if (Math.abs(kk) > 1e-6 && ww > 0) { r.push(s.per[p].r[a]); k.push(kk); W.push(ww); } }));
      if (!r.length) continue;
      if (kind === 'B') nw[a] = clampW(wmedian(r.map((x, i) => x / k[i]), W.map((x, i) => x * Math.abs(k[i]))));
      else { const [w, v] = irls(r, k, W); nw[a] = clampW(w); nv[a] = Math.max(-2, Math.min(2, v)); }
    }
    let acc = false; // демпфированный шаг: α = 1, ½, ¼, ⅒
    for (const al of [1, 0.5, 0.25, 0.1]) {
      const c2 = { w: sp.w.map((x, i) => x + al * (nw[i] - x)), v: sp.v ? sp.v.map((x, i) => x + al * (nv[i] - x)) : null }, o = obj(c2);
      if (o < best - 1e-10) { best = o; bs = c2; sp = c2; acc = true; break; }
    }
    if (!acc) break;
  }
  for (const d of [0.3, 0.15, 0.08, 0.04, 0.02]) for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < 22; a++) for (const sg of [1, -1]) {
      const tr = clone(bs); tr.w[a] = Math.max(0, tr.w[a] + sg * d); const o = obj(tr); if (o < best - 1e-10) { best = o; bs = tr; }
    }
    if (kind === 'Q') for (let a = 0; a < 22; a++) for (const sg of [1, -1]) {
      const tr = clone(bs); tr.v[a] += sg * d / 4; const o = obj(tr); if (o < best - 1e-10) { best = o; bs = tr; }
    }
  }
  const c = 1 / meanRef(bs.w);
  bs = { w: bs.w.map((x) => x * c), v: bs.v ? bs.v.map((x) => x * c * c) : null };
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
      const pr = s.per[p], { k, ok } = solveK(s, specs[si], pr.e0t), sc = schemeAt(s, specs[si], k);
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
    const pr = s.per[p], { k } = solveK(s, sp, pr.e0t), sc = schemeAt(s, sp, k);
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
  const res = { A: {}, B1: {}, B2: {}, C1: {}, C2: {}, P1: {}, P2: {}, PC1: {}, PC2: {}, Q1: {}, Q2: {} };
  const put = (name, iso, sx, sp) => { (res[name][iso] ||= [null, null])[sx - 1] = sp; };
  for (const sx of [1, 2]) {
    const all = bySex(sx);
    const b1 = fitProfile(all, PS_ALL, 'B'), p1 = fitP(all, PS_ALL), q1 = fitProfile(all, PS_ALL, 'Q'); log(`pooled sex ${sx}`);
    for (const iso of isos) {
      const own = all.filter((s) => s.iso === iso), rest = all.filter((s) => s.iso !== iso);
      put('A', iso, sx, { w: WA, v: null });
      put('B1', iso, sx, b1.sp); put('P1', iso, sx, p1.sp); put('Q1', iso, sx, q1.sp);
      put('C1', iso, sx, fitProfile(own, PS_ALL, 'B').sp); put('PC1', iso, sx, fitP(own, PS_ALL).sp); put('PC2', iso, sx, fitP(own, PS_FIT).sp); put('C2', iso, sx, fitProfile(own, PS_FIT, 'B').sp);
      put('B2', iso, sx, fitProfile(rest, PS_FIT, 'B').sp); put('P2', iso, sx, fitP(rest, PS_FIT).sp); put('Q2', iso, sx, fitProfile(rest, PS_FIT, 'Q').sp);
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
    const sc = schemeAt(s, sp, k); let bad = false;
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
    for (const sc of ['A', 'B1', 'C1', 'PC1', 'P1', 'Q1']) for (const iso of isos) { if (sc !== 'C1' && sc !== 'PC1' && iso !== isos[0]) continue;
      for (const sx of [1, 2]) specs[sc][iso][sx - 1].w.forEach((w, a) => out([sc, sc === 'C1' || sc === 'PC1' ? iso : 'ALL', sx, AGES[a], w.toFixed(3), specs[sc][iso][sx - 1].v ? specs[sc][iso][sx - 1].v[a].toFixed(4) : ''].join('\t'))); }
  } else if (cmd === 'mq') {
    const SC = ['A', 'B1', 'B2', 'C1', 'C2', 'P2', 'PC1', 'PC2'], E = {};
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
    for (const sc of ['A', 'B1', 'B2', 'C1', 'C2', 'P2', 'PC1', 'PC2', 'Q2']) for (const iso of isos)
      out([sc, iso, ...metricRow(metricsCountry(pair(iso), specs[sc][iso])).map((x) => f2(x, 3))].join('\t'));
  } else {
    out(['scheme', 'n', 'unreach', 'monoViol', 'sBad', 'ageNonMono', 'maxJump', 'firstFail'].join('\t'));
    const BK = {};
    for (const sc of ['A', 'B1', 'C1', 'P1', 'PC1', 'Q1']) {
      const bk = (BK[sc] = {});
      const t = { n: 0, unreach: 0, monoViol: 0, sBad: 0, ageNonMono: 0, maxJump: 0, firstFail: Infinity };
      for (const iso of isos) pair(iso).forEach((s) => { const r = stability(s, specs[sc][iso][s.sex - 1], bk); for (const k of Object.keys(t)) t[k] = k === 'maxJump' ? Math.max(t[k], r[k]) : k === 'firstFail' ? Math.min(t[k], r[k]) : t[k] + r[k]; });
      out([sc, ...Object.values(t).map((x) => (Number.isFinite(x) ? f2(x, 2) : 'none'))].join('\t'));
    }
    out(''); out(['scheme', 'e0bucket', 'points', 'unreach', 'S_bad', 'ageNonMono', 'monoViol'].join('\t'));
    for (const sc of Object.keys(BK)) for (const b of Object.keys(BK[sc])) out([sc, b, BK[sc][b].n, BK[sc][b].unreach, BK[sc][b].sBad, BK[sc][b].ageNonMono, BK[sc][b].monoViol].join('\t'));
  }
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
  else if (cmd === 'fit' || cmd === 'eval' || cmd === 'stab' || cmd === 'mq') stage2(rows, out, cmd);
  else if (cmd === 'wnorm') wnorm(rows, out, rest[0], rest[1]);
  else if (cmd === 'wstat') wstat(rows, out, rest[0]);
  else if (cmd === 'rises') rises(rows, out);
  else if (cmd === 'wdrift') wdrift(rows, out, rest[0], rest[1], rest[2]);
  else if (cmd === 'rho') rho(rows, out, rest[0], rest[1]);
  else if (cmd === 'rhot') rhot(rows, out, rest[0], rest[1], rest[2]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runCli(process.argv.slice(2));
