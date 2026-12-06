// population_mac.js
// Анализ среднего возраста матери (MAC) и формы ASFR по выгрузкам UN WPP 2024 (Median) с UN Data Portal.
// Node.js >= 18, ES-модули. Запуск:
//   node population_mac.js [папка_с_выгрузками=./data] [--step=5] [--out=./out]
// Подробности (что выгружать, как читать вывод): population_mac.md
//
// Стиль: плоский линейный код; функции только для простых и многократно повторяемых вещей
// (численные методы, форматирование).

import fs from 'node:fs';
import path from 'node:path';

// ============================================================================
// 0. Параметры и константы
// ============================================================================

const args = process.argv.slice(2);
let dataDir = './data';
let outDir = './out';
let sampleStep = 5; // шаг по годам для подгонки форм ASFR (1 = каждый год, дольше в ~5 раз)
for (const arg of args) {
  if (arg.startsWith('--step=')) sampleStep = Math.max(1, parseInt(arg.slice(7), 10) || 5);
  else if (arg.startsWith('--out=')) outDir = arg.slice(6);
  else dataDir = arg;
}

const Y_MIN = 1950;
const Y_MAX = 2100;
const Y0 = 2025; // базовый год модели
const SPAN = 75; // 2100 - 2025
const NB = 7; // группы 15-19 ... 45-49
const AGE_START = [15, 20, 25, 30, 35, 40, 45];
const MID = [17.5, 22.5, 27.5, 32.5, 37.5, 42.5, 47.5];
const SIGMA_CURRENT = 5.0; // SD текущей модели
const SHEPPARD = 25 / 12; // поправка Шеппарда h^2/12 для 5-летних групп
const SELECT_YEARS = [1950, 1975, 2000, 2025, 2050, 2075, 2100];
const WEIGHT_RATE = 0.02; // наклон весов женщин по возрасту для сценариев численности (на 1 год возраста)
const ORDER = ['CHN', 'IND', 'RUS', 'DEU', 'FRA', 'JPN', 'GBR', 'USA', 'NGA', 'NER', 'EGY', 'BRA', 'KOR', 'ITA', 'TUR', 'IRN'];

const ISO_KEYS = ['iso3', 'iso3code', 'iso3alphacode', 'iso3alpha', 'isocode', 'countrycode', 'locationcode'];
const NAME_KEYS = ['location', 'locationname', 'country', 'area', 'name'];
const YEAR_KEYS = ['timelabel', 'time', 'year', 'timeperiod', 'timeperiodlabel'];
const VARIANT_KEYS = ['variant', 'variantlabel', 'variantname', 'variantshortname'];
const AGE_START_KEYS = ['agestart'];
const AGE_END_KEYS = ['ageend'];
const AGE_LABEL_KEYS = ['agelabel', 'age', 'agegrp', 'agegroup', 'agerange'];
const VALUE_KEYS = ['value', 'val', 'obsvalue'];
const SEX_KEYS = ['sex', 'sexlabel', 'sexname'];
const INDICATOR_KEYS = ['indicator', 'indicatorname', 'indicatordisplayname', 'indicatorlabel'];

// ============================================================================
// 1. Простые вспомогательные функции
// ============================================================================

function normKey(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function firstNonEmpty(rec, keys) {
  for (const key of keys) {
    const v = rec[key];
    if (v !== undefined && v !== null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

function parseNumber(raw) {
  let v = String(raw).replace(/\s/g, '');
  if (v.includes(',') && !v.includes('.')) v = v.replace(',', '.');
  else v = v.replace(/,/g, '');
  const num = Number(v);
  return Number.isFinite(num) ? num : NaN;
}

function fmt(x, d = 1) {
  if (x === undefined || x === null || !Number.isFinite(x)) return '—';
  return x.toFixed(d);
}

function padL(s, n) {
  return String(s).padStart(n, ' ');
}

function padR(s, n) {
  return String(s).padEnd(n, ' ');
}

function printTable(title, headers, rows) {
  console.log('\n' + title);
  const widths = [];
  for (let j = 0; j < headers.length; j++) widths.push(String(headers[j]).length);
  for (const row of rows) {
    for (let j = 0; j < row.length; j++) {
      if (String(row[j]).length > widths[j]) widths[j] = String(row[j]).length;
    }
  }
  let line = '';
  for (let j = 0; j < headers.length; j++) line += (j === 0 ? padR(headers[j], widths[j]) : '  ' + padL(headers[j], widths[j]));
  console.log(line);
  for (const row of rows) {
    line = '';
    for (let j = 0; j < row.length; j++) line += (j === 0 ? padR(row[j], widths[j]) : '  ' + padL(row[j], widths[j]));
    console.log(line);
  }
}

function mean(values) {
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      sum += v;
      n++;
    }
  }
  return n > 0 ? sum / n : NaN;
}

function stdev(values) {
  const m = mean(values);
  let sum = 0;
  let n = 0;
  for (const v of values) {
    if (Number.isFinite(v)) {
      sum += (v - m) * (v - m);
      n++;
    }
  }
  return n > 1 ? Math.sqrt(sum / (n - 1)) : NaN;
}

function quantile(values, q) {
  const sorted = [];
  for (const v of values) if (Number.isFinite(v)) sorted.push(v);
  sorted.sort((a, b) => a - b);
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

function maxOf(values) {
  let best = -Infinity;
  for (const v of values) if (Number.isFinite(v) && v > best) best = v;
  return best === -Infinity ? NaN : best;
}

function minOf(values) {
  let best = Infinity;
  for (const v of values) if (Number.isFinite(v) && v < best) best = v;
  return best === Infinity ? NaN : best;
}

function absAll(values) {
  const out = [];
  for (const v of values) out.push(Math.abs(v));
  return out;
}

function correlation(xs, ys) {
  const n = xs.length;
  if (n < 3) return NaN;
  const mx = mean(xs);
  const my = mean(ys);
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxy += (xs[i] - mx) * (ys[i] - my);
    sxx += (xs[i] - mx) * (xs[i] - mx);
    syy += (ys[i] - my) * (ys[i] - my);
  }
  return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : NaN;
}

// Функция затухания модели: g(x) = (1 - e^{-c x}) / (1 - e^{-c}); при c -> 0 линейная
function gFun(x, c) {
  if (Math.abs(c) < 1e-6) return x;
  return (1 - Math.exp(-c * x)) / (1 - Math.exp(-c));
}

// Функция распределения стандартной нормали (Abramowitz–Stegun 7.1.26, ошибка ~1.5e-7)
function normCdf(x) {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  const erf = 1 - poly * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

// ============================================================================
// 2. Численные методы: Нелдер–Мид, золотое сечение, МНК
// ============================================================================

function nelderMead(fn, x0, steps, maxIter) {
  const n = x0.length;
  const pts = [x0.slice()];
  for (let i = 0; i < n; i++) {
    const v = x0.slice();
    v[i] += steps[i];
    pts.push(v);
  }
  const vals = [];
  for (let i = 0; i <= n; i++) vals.push(fn(pts[i]));
  for (let iter = 0; iter < maxIter; iter++) {
    for (let i = 1; i <= n; i++) {
      const pv = pts[i];
      const vv = vals[i];
      let j = i - 1;
      while (j >= 0 && vals[j] > vv) {
        pts[j + 1] = pts[j];
        vals[j + 1] = vals[j];
        j--;
      }
      pts[j + 1] = pv;
      vals[j + 1] = vv;
    }
    if (vals[n] - vals[0] < 1e-13) break;
    const centroid = [];
    for (let d = 0; d < n; d++) {
      let s = 0;
      for (let i = 0; i < n; i++) s += pts[i][d];
      centroid.push(s / n);
    }
    const worst = pts[n];
    const refl = [];
    for (let d = 0; d < n; d++) refl.push(centroid[d] + (centroid[d] - worst[d]));
    const fr = fn(refl);
    if (fr < vals[0]) {
      const expd = [];
      for (let d = 0; d < n; d++) expd.push(centroid[d] + 2 * (centroid[d] - worst[d]));
      const fe = fn(expd);
      if (fe < fr) {
        pts[n] = expd;
        vals[n] = fe;
      } else {
        pts[n] = refl;
        vals[n] = fr;
      }
    } else if (fr < vals[n - 1]) {
      pts[n] = refl;
      vals[n] = fr;
    } else {
      const con = [];
      for (let d = 0; d < n; d++) {
        if (fr < vals[n]) con.push(centroid[d] + 0.5 * (refl[d] - centroid[d]));
        else con.push(centroid[d] + 0.5 * (worst[d] - centroid[d]));
      }
      const fc = fn(con);
      if (fc < Math.min(fr, vals[n])) {
        pts[n] = con;
        vals[n] = fc;
      } else {
        for (let i = 1; i <= n; i++) {
          for (let d = 0; d < n; d++) pts[i][d] = pts[0][d] + 0.5 * (pts[i][d] - pts[0][d]);
          vals[i] = fn(pts[i]);
        }
      }
    }
  }
  let best = 0;
  for (let i = 1; i <= n; i++) if (vals[i] < vals[best]) best = i;
  return { x: pts[best], f: vals[best] };
}

function goldenMin(fn, lo, hi, iters) {
  const gr = (Math.sqrt(5) - 1) / 2;
  let a = lo;
  let b = hi;
  let c = b - gr * (b - a);
  let d = a + gr * (b - a);
  let fc = fn(c);
  let fd = fn(d);
  for (let i = 0; i < iters; i++) {
    if (fc < fd) {
      b = d;
      d = c;
      fd = fc;
      c = b - gr * (b - a);
      fc = fn(c);
    } else {
      a = c;
      c = d;
      fc = fd;
      d = a + gr * (b - a);
      fd = fn(d);
    }
  }
  return (a + b) / 2;
}

// МНК: X — массив строк (интерсепт добавляет вызывающий), y — массив. Возвращает {beta, sse} или null
function ols(X, y) {
  const n = y.length;
  const k = X[0].length;
  const A = [];
  for (let i = 0; i < k; i++) {
    const row = [];
    for (let j = 0; j <= k; j++) row.push(0);
    A.push(row);
  }
  for (let r = 0; r < n; r++) {
    for (let i = 0; i < k; i++) {
      A[i][k] += X[r][i] * y[r];
      for (let j = 0; j < k; j++) A[i][j] += X[r][i] * X[r][j];
    }
  }
  for (let col = 0; col < k; col++) {
    let piv = col;
    for (let r = col + 1; r < k; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    const tmp = A[col];
    A[col] = A[piv];
    A[piv] = tmp;
    if (Math.abs(A[col][col]) < 1e-12) return null;
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const factor = A[r][col] / A[col][col];
      for (let j = col; j <= k; j++) A[r][j] -= factor * A[col][j];
    }
  }
  const beta = [];
  for (let i = 0; i < k; i++) beta.push(A[i][k] / A[i][i]);
  let sse = 0;
  for (let r = 0; r < n; r++) {
    let pred = 0;
    for (let i = 0; i < k; i++) pred += beta[i] * X[r][i];
    sse += (y[r] - pred) * (y[r] - pred);
  }
  return { beta, sse };
}

// ============================================================================
// 3. Семейства форм ASFR (плотность по возрасту; нормировка не нужна — нормируем доли по группам)
// ============================================================================

function pdfNormal(a, x) {
  const z = (a - x[0]) / Math.exp(x[1]);
  return Math.exp(-0.5 * z * z);
}

// Гамма со сдвигом 15: x = a - 15
function pdfGamma15(a, x) {
  const t = a - 15;
  if (t <= 0) return 0;
  return Math.exp((Math.exp(x[0]) - 1) * Math.log(t) - t / Math.exp(x[1]));
}

// Хадвигер: f ~ x^{-3/2} exp(-H^2 (T/x + x/T - 2)); это обратное гауссово с mean=T, sd = T/(H*sqrt2)
function pdfHadwiger(a, x) {
  const T = Math.exp(x[0]);
  const H = Math.exp(x[1]);
  return Math.pow(a, -1.5) * Math.exp(-H * H * (T / a + a / T - 2));
}

// Тип Коэйла–Макнейла (двойная экспонента, форма фиксирована: 0.174, 0.2881, 6.06), параметры: a0 (сдвиг), k (масштаб)
function pdfCM(a, x) {
  const u = (a - x[0]) / Math.exp(x[1]) - 6.06;
  return Math.exp(-0.174 * u - Math.exp(-0.2881 * u));
}

// Skew-normal: параметры xi, ln(omega), alpha
function pdfSkew(a, x) {
  const z = (a - x[0]) / Math.exp(x[1]);
  return Math.exp(-0.5 * z * z) * normCdf(x[2] * z);
}

// Гамма со свободным сдвигом d (<18): x = a - d
function pdfGamma3(a, x) {
  if (x[0] >= 18) return NaN;
  const t = a - x[0];
  if (t <= 0) return 0;
  return Math.exp((Math.exp(x[1]) - 1) * Math.log(t) - t / Math.exp(x[2]));
}

const MODELS = [
  { name: 'normal', np: 2, pdf: pdfNormal, steps: [1.0, 0.1] },
  { name: 'gamma15', np: 2, pdf: pdfGamma15, steps: [0.1, 0.1] },
  { name: 'hadwiger', np: 2, pdf: pdfHadwiger, steps: [0.05, 0.1] },
  { name: 'cm', np: 2, pdf: pdfCM, steps: [1.0, 0.1] },
  { name: 'skewnorm', np: 3, pdf: pdfSkew, steps: [1.0, 0.1, 0.5] },
  { name: 'gamma3', np: 3, pdf: pdfGamma3, steps: [1.0, 0.1, 0.1] },
];

// Моменты стандартной формы CM (для стартовых значений)
let cmMass = 0;
let cmM1 = 0;
let cmM2 = 0;
for (let u = -20; u <= 300; u += 0.02) {
  const w = Math.exp(-0.174 * (u - 6.06) - Math.exp(-0.2881 * (u - 6.06)));
  cmMass += w;
  cmM1 += w * u;
  cmM2 += w * u * u;
}
const cmMean = cmM1 / cmMass;
const cmSd = Math.sqrt(cmM2 / cmMass - cmMean * cmMean);

function initParams(name, mac, sd) {
  if (name === 'normal') return [mac, Math.log(sd)];
  if (name === 'gamma15') {
    const m = mac - 15;
    return [Math.log((m * m) / (sd * sd)), Math.log((sd * sd) / m)];
  }
  if (name === 'hadwiger') return [Math.log(mac), Math.log(mac / (sd * Math.SQRT2))];
  if (name === 'cm') {
    const k0 = sd / cmSd;
    return [mac - k0 * cmMean, Math.log(k0)];
  }
  if (name === 'skewnorm') {
    const omega = sd / 0.826;
    return [mac - 0.564 * omega, Math.log(omega), 1.0];
  }
  // gamma3
  const m = mac - 10;
  return [10, Math.log((m * m) / (sd * sd)), Math.log((sd * sd) / m)];
}

// Доли рождений по 7 группам 15-19..45-49 из плотности (Симпсон, 10 подынтервалов); усечение 15–50 неявное
function sharesFromPdf(pdf, x) {
  const NS = 10;
  const h = 5 / NS;
  const q = [];
  let total = 0;
  for (let i = 0; i < NB; i++) {
    const lo = AGE_START[i];
    let s = pdf(lo, x) + pdf(lo + 5, x);
    for (let j = 1; j < NS; j++) s += pdf(lo + j * h, x) * (j % 2 === 1 ? 4 : 2);
    const v = (s * h) / 3;
    q.push(v);
    total += v;
  }
  if (!(total > 0) || !Number.isFinite(total)) return null;
  for (let i = 0; i < NB; i++) q[i] /= total;
  return q;
}

// Нормаль, интеграл по группам (усечённая на 15–50)
function sharesNormalBin(mu, sigma) {
  const q = [];
  let total = 0;
  for (let i = 0; i < NB; i++) {
    const lo = AGE_START[i];
    const v = normCdf((lo + 5 - mu) / sigma) - normCdf((lo - mu) / sigma);
    q.push(v);
    total += v;
  }
  if (!(total > 1e-9)) return null;
  for (let i = 0; i < NB; i++) q[i] /= total;
  return q;
}

// Нормаль, плотность в середине группы (вероятно, так считает текущая модель)
function sharesNormalMid(mu, sigma) {
  const q = [];
  let total = 0;
  for (let i = 0; i < NB; i++) {
    const z = (MID[i] - mu) / sigma;
    const v = Math.exp(-0.5 * z * z);
    q.push(v);
    total += v;
  }
  for (let i = 0; i < NB; i++) q[i] /= total;
  return q;
}

function meanOfShares(q) {
  let s = 0;
  for (let i = 0; i < NB; i++) s += MID[i] * q[i];
  return s;
}

function varOfShares(q) {
  const m = meanOfShares(q);
  let s = 0;
  for (let i = 0; i < NB; i++) s += q[i] * (MID[i] - m) * (MID[i] - m);
  return s;
}

// Семейство по (knob, sd): normal — knob = mu; gamma15 — knob = среднее без усечения; hadwiger — knob = T (среднее)
function sharesFamily(family, knob, sd) {
  if (family === 'normal') return sharesNormalBin(knob, sd);
  if (family === 'gamma15') {
    const m = knob - 15;
    return sharesFromPdf(pdfGamma15, [Math.log((m * m) / (sd * sd)), Math.log((sd * sd) / m)]);
  }
  return sharesFromPdf(pdfHadwiger, [Math.log(knob), Math.log(knob / (sd * Math.SQRT2))]);
}

// Подбирает положение так, чтобы групповое среднее (по серединам 17.5..47.5) равнялось target
function solveMean(family, sd, target) {
  let lo = family === 'normal' ? 5 : 16.2;
  let hi = family === 'normal' ? 60 : 48;
  for (let iter = 0; iter < 60; iter++) {
    const mid = (lo + hi) / 2;
    const q = sharesFamily(family, mid, sd);
    const m = q ? meanOfShares(q) : mid > 32 ? 47.5 : 17.5;
    if (m < target) lo = mid;
    else hi = mid;
  }
  const knob = (lo + hi) / 2;
  return { knob, q: sharesFamily(family, knob, sd) };
}

function sse(q, p) {
  let s = 0;
  for (let i = 0; i < NB; i++) s += (q[i] - p[i]) * (q[i] - p[i]);
  return s;
}

// Свободная подгонка семейства по долям p (МНК по долям, Нелдер–Мид с одним рестартом)
function fitModel(model, p, mac, sd) {
  const objective = (x) => {
    const q = sharesFromPdf(model.pdf, x);
    return q ? sse(q, p) * 1e4 : Infinity;
  };
  const x0 = initParams(model.name, mac, sd);
  const first = nelderMead(objective, x0, model.steps, 500);
  const stepsSmall = [];
  for (let i = 0; i < model.steps.length; i++) stepsSmall.push(model.steps[i] * 0.3);
  const second = nelderMead(objective, first.x, stepsSmall, 500);
  const best = second.f <= first.f ? second : first;
  return { x: best.x, q: sharesFromPdf(model.pdf, best.x) };
}

// Метрики ошибки формы и ошибки числа рождений (при заданной TFR ошибка рождений = отношение взвешенных долей)
function evaluateShape(p, q, wReal) {
  let di = 0;
  let maxErr = 0;
  for (let i = 0; i < NB; i++) {
    di += Math.abs(p[i] - q[i]);
    if (Math.abs(p[i] - q[i]) > maxErr) maxErr = Math.abs(p[i] - q[i]);
  }
  const plus = [];
  const minus = [];
  for (let i = 0; i < NB; i++) {
    plus.push(Math.exp(WEIGHT_RATE * (MID[i] - 32.5)));
    minus.push(Math.exp(-WEIGHT_RATE * (MID[i] - 32.5)));
  }
  const out = {
    di: 50 * di, // % рождений, «перетекших» в другую группу
    maxErr: 100 * maxErr, // п.п.
    bias: meanOfShares(q),
    worst: 0,
    plus: birthsError(p, q, plus),
    minus: birthsError(p, q, minus),
    real: wReal ? birthsError(p, q, wReal) : NaN,
  };
  out.worst = Math.max(Math.abs(out.plus), Math.abs(out.minus));
  return out;
}

function birthsError(p, q, w) {
  let num = 0;
  let den = 0;
  for (let i = 0; i < NB; i++) {
    num += (q[i] - p[i]) * w[i];
    den += p[i] * w[i];
  }
  return (100 * num) / den;
}

// Подгонка c для траектории v0 + (v1-v0) g(x, c): перебор c от -15 до 15 с шагом 0.05
function fitC(years, values, v0, v1) {
  let bestC = 0;
  let bestSse = Infinity;
  for (let k = 0; k <= 300; k++) {
    for (const sign of [1, -1]) {
      if (k === 0 && sign === -1) continue;
      const c = sign * k * 0.05;
      let s = 0;
      for (let i = 0; i < years.length; i++) {
        const model = v0 + (v1 - v0) * gFun((years[i] - Y0) / SPAN, c);
        s += (model - values[i]) * (model - values[i]);
      }
      if (s < bestSse - 1e-12) {
        bestSse = s;
        bestC = c;
      }
    }
  }
  return { c: bestC, rmse: Math.sqrt(bestSse / years.length) };
}

function rmseFor(years, values, v0, v1, c) {
  let s = 0;
  let maxAbs = 0;
  for (let i = 0; i < years.length; i++) {
    const model = v0 + (v1 - v0) * gFun((years[i] - Y0) / SPAN, c);
    s += (model - values[i]) * (model - values[i]);
    if (Math.abs(model - values[i]) > maxAbs) maxAbs = Math.abs(model - values[i]);
  }
  return { rmse: Math.sqrt(s / years.length), maxAbs };
}

// ============================================================================
// 4. Чтение выгрузок
// ============================================================================

function parseDelimited(text, delim) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === delim) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (ch !== '\r') cell += ch;
  }
  if (cell !== '' || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function kindFromText(text) {
  const t = String(text).toLowerCase();
  if (t.includes('mean age')) return 'mac';
  if (t.includes('total fertility') || t.includes('tfr')) return 'tfr';
  if (t.includes('age of mother') || t.includes('asfr') || t.includes('fertility rate')) return 'asfr';
  if (t.includes('population')) return 'pop';
  return '';
}

function kindFromFileName(name) {
  const low = name.toLowerCase();
  if (low.includes('asfr')) return 'asfr';
  if (low.includes('mac') || low.includes('mean')) return 'mac';
  if (low.includes('tfr')) return 'tfr';
  if (low.includes('pop')) return 'pop';
  if (/(^|\D)17(\D|$)/.test(low)) return 'asfr';
  if (/(^|\D)18(\D|$)/.test(low)) return 'mac';
  if (/(^|\D)19(\D|$)/.test(low)) return 'tfr';
  return '';
}

if (!fs.existsSync(dataDir)) {
  console.error(`Папка с выгрузками не найдена: ${dataDir}\nСм. population_mac.md, раздел «Что выгрузить».`);
  process.exit(1);
}

const store = { asfr: {}, mac: {}, tfr: {}, pop: {} };
const warnings = [];
const fileSummary = [];
const files = fs.readdirSync(dataDir).filter((f) => /\.(csv|tsv|txt|json)$/i.test(f)).sort();
if (files.length === 0) {
  console.error(`В ${dataDir} нет файлов .csv/.json. См. population_mac.md.`);
  process.exit(1);
}

for (const file of files) {
  const text = fs.readFileSync(path.join(dataDir, file), 'utf8').replace(/^\uFEFF/, '');
  const records = [];
  if (/\.json$/i.test(file)) {
    const parsed = JSON.parse(text);
    let list = [];
    if (Array.isArray(parsed)) list = parsed;
    else if (Array.isArray(parsed.data)) list = parsed.data;
    else {
      for (const key of Object.keys(parsed)) if (Array.isArray(parsed[key]) && list.length === 0) list = parsed[key];
    }
    for (const item of list) {
      const rec = {};
      for (const k of Object.keys(item)) rec[normKey(k)] = item[k];
      records.push(rec);
    }
  } else {
    const nl = text.indexOf('\n');
    const firstLine = nl > 0 ? text.slice(0, nl) : text;
    let delim = ',';
    const semis = firstLine.split(';').length;
    const tabs = firstLine.split('\t').length;
    const commas = firstLine.split(',').length;
    if (semis > commas && semis >= tabs) delim = ';';
    else if (tabs > commas && tabs > semis) delim = '\t';
    const table = parseDelimited(text, delim);
    let headerRow = -1;
    for (let r = 0; r < Math.min(table.length, 15); r++) {
      for (let c = 0; c < table[r].length; c++) {
        if (VALUE_KEYS.includes(normKey(table[r][c]))) headerRow = r;
      }
      if (headerRow >= 0) break;
    }
    if (headerRow < 0) {
      warnings.push(`${file}: не найден столбец Value, файл пропущен`);
      continue;
    }
    const header = [];
    for (const cell of table[headerRow]) header.push(normKey(cell));
    for (let r = headerRow + 1; r < table.length; r++) {
      if (table[r].length < 2) continue;
      const rec = {};
      for (let c = 0; c < header.length; c++) rec[header[c]] = table[r][c];
      records.push(rec);
    }
  }

  const fileKind = kindFromFileName(file);
  const kept = { asfr: 0, mac: 0, tfr: 0, pop: 0 };
  let skippedKind = 0;
  let skippedAge = 0;
  let skippedVariant = 0;
  let rangeYears = 0;
  for (const rec of records) {
    let kind = kindFromText(firstNonEmpty(rec, INDICATOR_KEYS));
    if (!kind) kind = fileKind;
    if (!kind) {
      skippedKind++;
      continue;
    }
    const variant = firstNonEmpty(rec, VARIANT_KEYS);
    if (variant && !/median|medium|estimate/i.test(variant)) {
      skippedVariant++;
      continue;
    }
    let iso = '';
    for (const key of ISO_KEYS) {
      const v = rec[key] === undefined ? '' : String(rec[key]).trim();
      if (/^[A-Za-z]{3}$/.test(v)) {
        iso = v.toUpperCase();
        break;
      }
    }
    if (!iso) iso = firstNonEmpty(rec, NAME_KEYS);
    const yearText = firstNonEmpty(rec, YEAR_KEYS);
    const yearMatches = yearText.match(/\d{4}/g);
    if (!iso || !yearMatches) continue;
    if (yearMatches.length > 1) rangeYears++;
    const year = Number(yearMatches[0]);
    if (year < Y_MIN || year > Y_MAX) continue;
    const value = parseNumber(firstNonEmpty(rec, VALUE_KEYS));
    if (!Number.isFinite(value)) continue;

    if (kind === 'mac' || kind === 'tfr') {
      if (!store[kind][iso]) store[kind][iso] = {};
      store[kind][iso][year] = value;
      kept[kind]++;
      continue;
    }

    // ASFR и население: нужен 5-летний возрастной интервал
    let ageStart = NaN;
    let ageEnd = NaN;
    const startText = firstNonEmpty(rec, AGE_START_KEYS);
    const endText = firstNonEmpty(rec, AGE_END_KEYS);
    if (startText !== '' && endText !== '') {
      ageStart = Number(startText);
      ageEnd = Number(endText);
    } else {
      const m = firstNonEmpty(rec, AGE_LABEL_KEYS).match(/(\d+)\s*[-–—]\s*(\d+)/);
      if (m) {
        ageStart = Number(m[1]);
        ageEnd = Number(m[2]);
      }
    }
    const span = ageEnd - ageStart;
    if (!Number.isFinite(ageStart) || !(span === 4 || span === 5)) {
      skippedAge++;
      continue;
    }
    if (kind === 'pop') {
      const sex = firstNonEmpty(rec, SEX_KEYS).toLowerCase();
      if (!sex.startsWith('f')) continue;
    }
    if (!store[kind][iso]) store[kind][iso] = {};
    if (!store[kind][iso][year]) store[kind][iso][year] = {};
    store[kind][iso][year][ageStart] = value;
    kept[kind]++;
  }
  fileSummary.push(`${file}: записей ${records.length}; ASFR ${kept.asfr}, MAC ${kept.mac}, TFR ${kept.tfr}, население ${kept.pop}`);
  if (skippedKind > 0) warnings.push(`${file}: ${skippedKind} строк без распознанного показателя (назовите файл asfr/mac/tfr/pop или 17/18/19)`);
  if (skippedAge > 0) warnings.push(`${file}: ${skippedAge} строк без 5-летнего возрастного интервала пропущено`);
  if (skippedVariant > 0) warnings.push(`${file}: ${skippedVariant} строк не варианта Median/Estimates пропущено`);
  if (rangeYears > 0) warnings.push(`${file}: ${rangeYears} строк с интервалом лет (берётся первый год) — проверьте, что выгружены годовые данные`);
}

console.log('=== population_mac.js: данные UN WPP 2024 (Median) ===');
for (const line of fileSummary) console.log(line);

// ============================================================================
// 5. Подготовка наблюдений: доли по группам, MAC, SD, TFR
// ============================================================================

const foundIso = Object.keys(store.asfr);
const isoList = [];
for (const iso of ORDER) if (foundIso.includes(iso)) isoList.push(iso);
const rest = [];
for (const iso of foundIso) if (!ORDER.includes(iso)) rest.push(iso);
rest.sort();
for (const iso of rest) isoList.push(iso);
if (isoList.length === 0) {
  console.error('Не найдено ни одной страны с ASFR (показатель 17). Проверьте файлы.');
  process.exit(1);
}
console.log(`Страны (${isoList.length}): ${isoList.join(', ')}`);

const obs = {}; // obs[iso][year]
for (const iso of isoList) {
  obs[iso] = {};
  for (const yearKey of Object.keys(store.asfr[iso])) {
    const year = Number(yearKey);
    const ages = store.asfr[iso][yearKey];
    const f = [];
    let complete = true;
    for (let i = 0; i < NB; i++) {
      const v = ages[AGE_START[i]];
      if (v === undefined) complete = false;
      f.push(v);
    }
    if (!complete) continue;
    let total = 0;
    for (let i = 0; i < NB; i++) total += f[i];
    if (!(total > 0)) continue;
    const p = [];
    for (let i = 0; i < NB; i++) p.push(f[i] / total);
    let outsideSum = 0;
    for (const ageKey of Object.keys(ages)) {
      if (Number(ageKey) < 15 || Number(ageKey) >= 50) outsideSum += ages[ageKey];
    }
    const macCalc = meanOfShares(p);
    const variance = varOfShares(p);
    let wReal = null;
    if (store.pop[iso] && store.pop[iso][yearKey]) {
      const popAges = store.pop[iso][yearKey];
      const w = [];
      for (let i = 0; i < NB; i++) w.push(popAges[AGE_START[i]]);
      if (!w.includes(undefined)) wReal = w;
    }
    const macPub = store.mac[iso] ? store.mac[iso][year] : undefined;
    const tfrPub = store.tfr[iso] ? store.tfr[iso][year] : undefined;
    obs[iso][year] = {
      year,
      f,
      p,
      macCalc,
      macPub,
      macTarget: macPub !== undefined ? macPub : macCalc,
      tfrCalc: (5 * total) / 1000,
      tfrPub,
      sdRaw: Math.sqrt(variance),
      sdSh: variance > SHEPPARD ? Math.sqrt(variance - SHEPPARD) : NaN,
      outsideShare: (100 * outsideSum) / (total + outsideSum),
      wReal,
    };
  }
}

function macAt(iso, y) {
  if (store.mac[iso] && store.mac[iso][y] !== undefined) return store.mac[iso][y];
  if (obs[iso] && obs[iso][y]) return obs[iso][y].macCalc;
  return undefined;
}

function tfrAt(iso, y) {
  if (store.tfr[iso] && store.tfr[iso][y] !== undefined) return store.tfr[iso][y];
  if (obs[iso] && obs[iso][y]) return obs[iso][y].tfrCalc;
  return undefined;
}

// ---- Минимальный файл с рядом MAC (страна, год, MAC): его достаточно для подбора g(x, c) ----
const SERIES_FROM = 2025; // с какого года писать ряд (1950 — вся история, файл в ~2 раза больше)
fs.mkdirSync(outDir, { recursive: true });
let seriesCsv = 'iso,year,mac\n';
let seriesRows = 0;
for (const iso of isoList) {
  for (let y = SERIES_FROM; y <= Y_MAX; y++) {
    const mv = macAt(iso, y);
    if (mv === undefined) continue;
    seriesCsv += iso + ',' + y + ',' + mv.toFixed(3) + '\n';
    seriesRows++;
  }
}
const seriesPath = path.join(outDir, 'population_mac_series.csv');
fs.writeFileSync(seriesPath, seriesCsv);
console.log(`Ряд MAC ${SERIES_FROM}–${Y_MAX}: ${seriesRows} строк → ${seriesPath}`);

// ---- Контроль данных ----
const checkRows = [];
for (const iso of isoList) {
  const dTfr = [];
  const dMac = [];
  const outside = [];
  let years = 0;
  for (const yearKey of Object.keys(obs[iso])) {
    const o = obs[iso][yearKey];
    years++;
    if (o.tfrPub !== undefined) dTfr.push(o.tfrCalc - o.tfrPub);
    if (o.macPub !== undefined) dMac.push(o.macCalc - o.macPub);
    outside.push(o.outsideShare);
  }
  checkRows.push([
    iso,
    String(years),
    fmt(mean(absAll(dTfr)), 3),
    fmt(mean(dMac), 2),
    fmt(maxOf(absAll(dMac)), 2),
    fmt(mean(outside), 2),
  ]);
}
printTable(
  '0. Контроль: ASFR (15–49) против опубликованных TFR и MAC',
  ['страна', 'лет', '|ΔTFR| ср.', 'MACрасч−MACопубл ср.', 'макс |Δ|', '% вне 15–49'],
  checkRows
);
console.log('   MACрасч считается по серединам групп 17.5…47.5; если ср. Δ заметно ≠ 0, у ООН другая формула середин — скорректируйте MID.');

// ============================================================================
// 6. Вопрос 1: динамика MAC и траектория
// ============================================================================

const dynRows = [];
const fitRows = [];
const info = {}; // сводка по странам для дальнейших разделов
for (const iso of isoList) {
  const m = {};
  for (const y of SELECT_YEARS) m[y] = macAt(iso, y);
  const m2023 = macAt(iso, 2023);
  const m1990 = macAt(iso, 1990);

  const yearsFit = [];
  const macFit = [];
  const tfrFit = [];
  let peakYear = NaN;
  let peakValue = -Infinity;
  for (let y = Y0; y <= Y_MAX; y++) {
    const mv = macAt(iso, y);
    const tv = tfrAt(iso, y);
    if (mv === undefined || tv === undefined) continue;
    yearsFit.push(y);
    macFit.push(mv);
    tfrFit.push(tv);
    if (mv > peakValue) {
      peakValue = mv;
      peakYear = y;
    }
  }
  if (yearsFit.length < 20 || m[2025] === undefined || m[2100] === undefined) {
    console.log(`  ${iso}: недостаточно данных MAC/TFR за 2025–2100, пропуск в разделе 1`);
    continue;
  }
  const mac0 = m[2025];
  const mac1 = m[2100];
  const tfr0 = tfrAt(iso, 2025);
  const tfr1 = tfrAt(iso, 2100);
  const delta = mac1 - mac0;
  const frac2050 = Math.abs(delta) >= 0.3 ? (m[2050] - mac0) / delta : NaN;

  const constFit = rmseFor(yearsFit, macFit, mac0, mac0, 0);
  const linFit = rmseFor(yearsFit, macFit, mac0, mac1, 0);
  const expC = fitC(yearsFit, macFit, mac0, mac1);
  const expFit = rmseFor(yearsFit, macFit, mac0, mac1, expC.c);
  const tfrC = fitC(yearsFit, tfrFit, tfr0, tfr1);

  let stage = 'низкая (<2.1)';
  if (tfr0 >= 4) stage = 'высокая (≥4)';
  else if (tfr0 >= 2.1) stage = 'средняя (2.1–4)';

  info[iso] = {
    iso,
    stage,
    tfr0,
    tfr1,
    mac0,
    mac1,
    delta,
    frac2050,
    cMac: expC.c,
    cTfr: tfrC.c,
    rmseConst: constFit.rmse,
    rmseLin: linFit.rmse,
    rmseExp: expFit.rmse,
    maxExp: expFit.maxAbs,
    rmseTfr: tfrC.rmse,
  };

  dynRows.push([
    iso,
    fmt(tfr0, 2),
    fmt(m[1950]),
    fmt(m[1975]),
    fmt(m[2000]),
    fmt(mac0),
    fmt(m[2050]),
    fmt(m[2075]),
    fmt(mac1),
    fmt(m2023 !== undefined && m[1950] !== undefined ? ((m2023 - m[1950]) / 73) * 10 : NaN, 2),
    fmt(m2023 !== undefined && m1990 !== undefined ? ((m2023 - m1990) / 33) * 10 : NaN, 2),
    fmt((delta / SPAN) * 10, 2),
    String(peakYear),
  ]);
  fitRows.push([
    iso,
    fmt(delta, 2),
    fmt(frac2050, 2),
    fmt(expC.c, 2),
    fmt(constFit.rmse, 2),
    fmt(linFit.rmse, 2),
    fmt(expFit.rmse, 2),
    fmt(expFit.maxAbs, 2),
    fmt(tfrC.c, 2),
    fmt(tfrC.rmse, 3),
  ]);
}
printTable(
  '1a. MAC по годам (лет) и тренд (лет за 10 лет); peak — год максимума в 2025–2100',
  ['страна', 'TFR25', '1950', '1975', '2000', '2025', '2050', '2075', '2100', 'тр.50–23', 'тр.90–23', 'тр.25–00', 'peak'],
  dynRows
);
printTable(
  '1b. Траектория MAC(x) = m0 + (m1−m0)·g(x,c), m0=MAC2025, m1=MAC2100 (ООН). RMSE, лет, против ряда ООН 2025–2100',
  ['страна', 'Δ25→00', 'доля к 2050', 'c MAC', 'RMSE const', 'RMSE лин', 'RMSE exp', 'макс|e| exp', 'c TFR', 'RMSE TFR'],
  fitRows
);
console.log('   доля к 2050 = (MAC2050−MAC2025)/(MAC2100−MAC2025): 0.33 — линейно; >0.5 — насыщение (c>0); <0.33 — ускорение (c<0).');

// ---- по группам стран ----
const stageNames = ['высокая (≥4)', 'средняя (2.1–4)', 'низкая (<2.1)'];
const stageRows = [];
for (const stage of stageNames) {
  const list = [];
  for (const iso of isoList) if (info[iso] && info[iso].stage === stage) list.push(info[iso]);
  if (list.length === 0) continue;
  const names = [];
  const deltas = [];
  const cs = [];
  const rc = [];
  const rl = [];
  const re = [];
  const macs = [];
  for (const it of list) {
    names.push(it.iso);
    deltas.push(it.delta);
    cs.push(it.cMac);
    rc.push(it.rmseConst);
    rl.push(it.rmseLin);
    re.push(it.rmseExp);
    macs.push(it.mac0);
  }
  stageRows.push([
    stage,
    names.join(' '),
    fmt(mean(macs)),
    fmt(mean(deltas), 2),
    fmt(mean(cs), 2),
    fmt(mean(rc), 2),
    fmt(mean(rl), 2),
    fmt(mean(re), 2),
  ]);
}
printTable(
  '1c. По стадии перехода (TFR 2025): средние',
  ['группа', 'страны', 'MAC25', 'Δ25→00', 'c MAC', 'RMSE const', 'RMSE лин', 'RMSE exp'],
  stageRows
);

// ---- зависимость MAC от TFR (внутри стран) ----
function withinSlope(rows) {
  const sumX = {};
  const sumY = {};
  const cnt = {};
  for (const r of rows) {
    if (!cnt[r.iso]) {
      cnt[r.iso] = 0;
      sumX[r.iso] = 0;
      sumY[r.iso] = 0;
    }
    cnt[r.iso]++;
    sumX[r.iso] += r.tfr;
    sumY[r.iso] += r.mac;
  }
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const r of rows) {
    const dx = r.tfr - sumX[r.iso] / cnt[r.iso];
    const dy = r.mac - sumY[r.iso] / cnt[r.iso];
    sxy += dx * dy;
    sxx += dx * dx;
    syy += dy * dy;
  }
  return { slope: sxx > 0 ? sxy / sxx : NaN, r2: sxx > 0 && syy > 0 ? (sxy * sxy) / (sxx * syy) : NaN, n: rows.length };
}

const macTfrRows = [];
for (const iso of isoList) {
  for (let y = Y_MIN; y <= Y_MAX; y++) {
    const mv = macAt(iso, y);
    const tv = tfrAt(iso, y);
    if (mv !== undefined && tv !== undefined) macTfrRows.push({ iso, y, mac: mv, tfr: tv });
  }
}
// выборки: [подпись, год от, год до, TFR от (включая), TFR до (исключая)]
const subsets = [
  ['все годы', 0, 9999, 0, 99],
  ['история 1950–2023', 0, 2023, 0, 99],
  ['прогноз 2024–2100', 2024, 9999, 0, 99],
  ['TFR ≥ 4', 0, 9999, 4, 99],
  ['2.1 ≤ TFR < 4', 0, 9999, 2.1, 4],
  ['1.5 ≤ TFR < 2.1', 0, 9999, 1.5, 2.1],
  ['TFR < 1.5', 0, 9999, 0, 1.5],
];
const slopeRows = [];
for (const sp of subsets) {
  const sub = [];
  for (const r of macTfrRows) {
    if (r.y >= sp[1] && r.y <= sp[2] && r.tfr >= sp[3] && r.tfr < sp[4]) sub.push(r);
  }
  const res = withinSlope(sub);
  slopeRows.push([sp[0], String(res.n), fmt(res.slope, 2), fmt(res.r2, 2)]);
}
printTable(
  '1d. MAC на TFR внутри стран (фикс. эффекты стран): наклон = лет MAC на +1.0 TFR',
  ['выборка', 'n', 'наклон', 'R² внутри'],
  slopeRows
);

// ---- правило для MAC2100 (если ориентира ООН нет) ----
const ruleCountries = [];
for (const iso of isoList) if (info[iso]) ruleCountries.push(iso);
if (ruleCountries.length >= 6) {
  const rule1X = [];
  const rule2X = [];
  const ruleY = [];
  for (const iso of ruleCountries) {
    rule1X.push([1, info[iso].mac0]);
    rule2X.push([1, info[iso].mac0, info[iso].tfr1]);
    ruleY.push(info[iso].mac1);
  }
  const rules = [
    ['MAC2100 = a + b·MAC2025', rule1X],
    ['MAC2100 = a + b·MAC2025 + d·TFR2100', rule2X],
  ];
  const ruleRows = [];
  for (const [label, X] of rules) {
    const full = ols(X, ruleY);
    let coefText = '';
    if (full) {
      const parts = [];
      for (const b of full.beta) parts.push(fmt(b, 3));
      coefText = parts.join('; ');
    }
    let sst = 0;
    const ybar = mean(ruleY);
    for (const v of ruleY) sst += (v - ybar) * (v - ybar);
    let looSse = 0;
    for (let leave = 0; leave < ruleY.length; leave++) {
      const Xs = [];
      const ys = [];
      for (let i = 0; i < ruleY.length; i++) {
        if (i === leave) continue;
        Xs.push(X[i]);
        ys.push(ruleY[i]);
      }
      const fit = ols(Xs, ys);
      if (!fit) continue;
      let pred = 0;
      for (let j = 0; j < X[leave].length; j++) pred += fit.beta[j] * X[leave][j];
      looSse += (ruleY[leave] - pred) * (ruleY[leave] - pred);
    }
    ruleRows.push([
      label,
      full ? coefText : '—',
      full ? fmt(1 - full.sse / sst, 2) : '—',
      full ? fmt(Math.sqrt(full.sse / ruleY.length), 2) : '—',
      fmt(Math.sqrt(looSse / ruleY.length), 2),
    ]);
  }
  printTable(
    '1e. Правило для цели MAC2100 по выборке стран (n=' + ruleY.length + '; мало — только ориентир)',
    ['модель', 'коэффициенты', 'R²', 'RMSE, лет', 'LOO-RMSE, лет'],
    ruleRows
  );
}

// ============================================================================
// 7. Вопрос 2: SD и форма ASFR
// ============================================================================

const sampleYears = [];
for (let y = Y_MIN; y <= Y_MAX; y++) {
  if ((y - Y_MIN) % sampleStep === 0 || y === 2025 || y === 2100) sampleYears.push(y);
}

const CAND = ['cur_mid', 'cur_bin', 'N5_mm', 'N_mm', 'normal', 'gamma15', 'hadwiger', 'cm', 'skewnorm', 'gamma3'];
const CAND_NP = { cur_mid: 0, cur_bin: 0, N5_mm: 0, N_mm: 1, normal: 2, gamma15: 2, hadwiger: 2, cm: 2, skewnorm: 3, gamma3: 3 };
const CAND_LABEL = {
  cur_mid: 'текущая: μ=MAC, σ=5, плотность в центре группы',
  cur_bin: 'μ=MAC, σ=5, интеграл по группе',
  N5_mm: 'усеч. нормаль, σ=5, μ подобрано под MAC',
  N_mm: 'усеч. нормаль, σ подогнано, μ под MAC',
  normal: 'усеч. нормаль (μ,σ свободны)',
  gamma15: 'гамма со сдвигом 15 (k,θ)',
  hadwiger: 'Хадвигер (H,T)',
  cm: 'Коэйл–Макнейл-тип (a0,k)',
  skewnorm: 'skew-normal (ξ,ω,α)',
  gamma3: 'гамма, сдвиг свободен (d,k,θ)',
};

console.log(`\nПодгонка форм ASFR: ${sampleYears.length} лет × ${isoList.length} стран × ${MODELS.length} семейств (шаг ${sampleStep})…`);

const results = [];
const resBy = {};
for (const iso of isoList) {
  resBy[iso] = {};
  for (const y of sampleYears) {
    const o = obs[iso][y];
    if (!o) continue;
    const q = {};
    q.cur_mid = sharesNormalMid(o.macTarget, SIGMA_CURRENT);
    q.cur_bin = sharesNormalBin(o.macTarget, SIGMA_CURRENT);
    q.N5_mm = solveMean('normal', SIGMA_CURRENT, o.macTarget).q;
    const sigmaMm = goldenMin((s) => {
      const qq = solveMean('normal', s, o.macTarget).q;
      return qq ? sse(qq, o.p) : Infinity;
    }, 1.5, 15, 32);
    q.N_mm = solveMean('normal', sigmaMm, o.macTarget).q;
    const sdStart = Number.isFinite(o.sdSh) ? o.sdSh : o.sdRaw;
    const params = {};
    for (const model of MODELS) {
      const fit = fitModel(model, o.p, o.macCalc, sdStart);
      q[model.name] = fit.q;
      params[model.name] = fit.x;
    }
    const metrics = {};
    for (const name of CAND) {
      if (!q[name]) {
        metrics[name] = null;
        continue;
      }
      metrics[name] = evaluateShape(o.p, q[name], o.wReal);
      metrics[name].bias = metrics[name].bias - o.macTarget;
    }
    const res = {
      iso,
      year: y,
      mac: o.macTarget,
      tfr: o.tfrPub !== undefined ? o.tfrPub : o.tfrCalc,
      sdSh: o.sdSh,
      sdRaw: o.sdRaw,
      sigmaMm,
      sigmaFree: Math.exp(params.normal[1]),
      muFree: params.normal[0],
      metrics,
    };
    results.push(res);
    resBy[iso][y] = res;
  }
}
console.log(`Готово: ${results.length} наблюдений (страна×год).`);

// ---- SD по годам ----
const sdYearRows = [];
const sigmaYearRows = [];
for (const iso of isoList) {
  const rowSd = [iso];
  const rowSg = [iso];
  for (const y of SELECT_YEARS) {
    const r = resBy[iso][y];
    rowSd.push(r ? fmt(r.sdSh, 2) : '—');
    rowSg.push(r ? fmt(r.sigmaMm, 2) : '—');
  }
  sdYearRows.push(rowSd);
  sigmaYearRows.push(rowSg);
}
const yearHeaders = ['страна'];
for (const y of SELECT_YEARS) yearHeaders.push(String(y));
printTable('2a. SD возраста матери из ASFR с поправкой Шеппарда (var − 25/12), лет', yearHeaders, sdYearRows);
printTable('2b. σ усечённой нормали (μ подобрано под MAC), подгонка по долям, лет', yearHeaders, sigmaYearRows);

// ---- Сводка по странам ----
const sdCountryRows = [];
for (const iso of isoList) {
  const all = [];
  const proj = [];
  const hist = [];
  const sigProj = [];
  const macs = [];
  const tfrs = [];
  const sdsForCorr = [];
  for (const y of sampleYears) {
    const r = resBy[iso][y];
    if (!r || !Number.isFinite(r.sdSh)) continue;
    all.push(r.sdSh);
    if (y >= 2025) {
      proj.push(r.sdSh);
      sigProj.push(r.sigmaMm);
    } else hist.push(r.sdSh);
    macs.push(r.mac);
    tfrs.push(r.tfr);
    sdsForCorr.push(r.sdSh);
  }
  if (info[iso]) {
    info[iso].sdStar = mean(proj);
    info[iso].sigmaMm = mean(sigProj);
  }
  const biasMid = [];
  for (const y of sampleYears) {
    const r = resBy[iso][y];
    if (r && r.metrics.cur_mid) biasMid.push(r.metrics.cur_mid.bias);
  }
  sdCountryRows.push([
    iso,
    fmt(mean(hist), 2),
    fmt(mean(proj), 2),
    fmt(stdev(all), 2),
    fmt(minOf(all), 2) + '–' + fmt(maxOf(all), 2),
    fmt(mean(sigProj), 2),
    fmt(correlation(sdsForCorr, macs), 2),
    fmt(correlation(sdsForCorr, tfrs), 2),
    fmt(mean(biasMid), 2),
  ]);
}
printTable(
  '2c. SD (Шеппард) по странам; корреляции внутри страны по годам; смещение среднего текущей модели',
  ['страна', 'SD 1950–23', 'SD 2025–00', 'ст.откл. во времени', 'min–max', 'σ_mm 2025–00', 'r(SD,MAC)', 'r(SD,TFR)', 'ср.модели−MAC'],
  sdCountryRows
);

// ---- Регрессии SD ----
function printSdRegressions(title, rows) {
  const specs = [
    { name: 'константа', mac: false, tfr: false, fe: false },
    { name: 'MAC', mac: true, tfr: false, fe: false },
    { name: 'TFR', mac: false, tfr: true, fe: false },
    { name: 'MAC + TFR', mac: true, tfr: true, fe: false },
    { name: 'страна (FE)', mac: false, tfr: false, fe: true },
    { name: 'FE + MAC', mac: true, tfr: false, fe: true },
    { name: 'FE + TFR', mac: false, tfr: true, fe: true },
    { name: 'FE + MAC + TFR', mac: true, tfr: true, fe: true },
  ];
  const n = rows.length;
  let ysum = 0;
  for (const r of rows) ysum += r.y;
  const ybar = ysum / n;
  let sst = 0;
  for (const r of rows) sst += (r.y - ybar) * (r.y - ybar);
  const gSum = {};
  const gCnt = {};
  for (const r of rows) {
    if (!gCnt[r.iso]) {
      gCnt[r.iso] = 0;
      gSum[r.iso] = { y: 0, mac: 0, tfr: 0 };
    }
    gCnt[r.iso]++;
    gSum[r.iso].y += r.y;
    gSum[r.iso].mac += r.mac;
    gSum[r.iso].tfr += r.tfr;
  }
  const out = [];
  for (const spec of specs) {
    const X = [];
    const y = [];
    for (const r of rows) {
      const g = gSum[r.iso];
      const cnt = gCnt[r.iso];
      const x = spec.fe ? [] : [1];
      if (spec.mac) x.push(spec.fe ? r.mac - g.mac / cnt : r.mac);
      if (spec.tfr) x.push(spec.fe ? r.tfr - g.tfr / cnt : r.tfr);
      X.push(x);
      y.push(spec.fe ? r.y - g.y / cnt : r.y);
    }
    let sseValue = 0;
    let beta = [];
    if (X[0].length === 0) {
      for (const v of y) sseValue += v * v;
    } else {
      const fit = ols(X, y);
      if (!fit) continue;
      sseValue = fit.sse;
      beta = fit.beta;
    }
    let slopeMac = NaN;
    let slopeTfr = NaN;
    let pos = spec.fe ? 0 : 1;
    if (spec.mac) {
      slopeMac = beta[pos];
      pos++;
    }
    if (spec.tfr) slopeTfr = beta[pos];
    out.push([spec.name, fmt(1 - sseValue / sst, 2), fmt(Math.sqrt(sseValue / n), 2), fmt(slopeMac, 3), fmt(slopeTfr, 3)]);
  }
  printTable(title, ['модель', 'R²', 'RMSE, лет', 'наклон MAC', 'наклон TFR'], out);
}

const regSd = [];
const regSigma = [];
for (const r of results) {
  if (Number.isFinite(r.sdSh)) regSd.push({ iso: r.iso, mac: r.mac, tfr: r.tfr, y: r.sdSh });
  regSigma.push({ iso: r.iso, mac: r.mac, tfr: r.tfr, y: r.sigmaMm });
}
printSdRegressions(`2d. SD (Шеппард) ~ MAC, TFR, страна; n=${regSd.length}`, regSd);
printSdRegressions(`2e. σ_mm ~ MAC, TFR, страна; n=${regSigma.length}`, regSigma);

// ---- Качество форм ----
const poolRows = [];
const dominance2 = {};
const dominanceAll = {};
for (const name of CAND) {
  dominance2[name] = 0;
  dominanceAll[name] = 0;
}
for (const r of results) {
  let best2 = '';
  let bestAll = '';
  let v2 = Infinity;
  let vAll = Infinity;
  for (const name of ['normal', 'gamma15', 'hadwiger', 'cm']) {
    if (r.metrics[name] && r.metrics[name].di < v2) {
      v2 = r.metrics[name].di;
      best2 = name;
    }
  }
  for (const name of ['normal', 'gamma15', 'hadwiger', 'cm', 'skewnorm', 'gamma3']) {
    if (r.metrics[name] && r.metrics[name].di < vAll) {
      vAll = r.metrics[name].di;
      bestAll = name;
    }
  }
  if (best2) dominance2[best2]++;
  if (bestAll) dominanceAll[bestAll]++;
}
let anyReal = false;
for (const r of results) if (r.metrics.cur_mid && Number.isFinite(r.metrics.cur_mid.real)) anyReal = true;
for (const name of CAND) {
  const di = [];
  const mx = [];
  const bias = [];
  const plus = [];
  const minus = [];
  const real = [];
  for (const r of results) {
    const m = r.metrics[name];
    if (!m) continue;
    di.push(m.di);
    mx.push(m.maxErr);
    bias.push(m.bias);
    plus.push(Math.abs(m.plus));
    minus.push(Math.abs(m.minus));
    real.push(Math.abs(m.real));
  }
  poolRows.push([
    name,
    String(CAND_NP[name]),
    fmt(mean(di), 2),
    fmt(quantile(di, 0.5), 2),
    fmt(quantile(di, 0.9), 2),
    fmt(maxOf(di), 2),
    fmt(mean(mx), 2),
    fmt(mean(bias), 2),
    fmt(mean(plus), 2),
    fmt(mean(minus), 2),
    anyReal ? fmt(mean(real), 2) : '—',
    name === 'cur_mid' || name === 'cur_bin' || name === 'N5_mm' || name === 'N_mm' ? '' : `${dominance2[name]}/${dominanceAll[name]}`,
  ]);
}
printTable(
  '2f. Ошибка формы ASFR по всем странам и годам. DI — доля рождений в «неверной» группе, %; |Δрожд.| — ошибка рождений при TFR верной, %',
  ['модель', 'парам.', 'DI ср.', 'DI мед.', 'DI p90', 'DI макс', 'макс.ошибка доли п.п.', 'ср.−MAC, лет', '|Δрожд.| старше', '|Δрожд.| моложе', '|Δрожд.| факт', 'лучшая 2п/все'],
  poolRows
);
console.log('   веса «старше»/«моложе» — женщины по возрасту с наклоном ±' + WEIGHT_RATE + '/год (когорты стареют / растут); «факт» — по женщинам из файла населения (если выгружен).');
console.log('   «лучшая 2п/все» — в скольких наблюдениях семейство даёт минимальный DI среди 2-параметрических / среди всех свободных.');
for (const name of CAND) console.log(`   ${padR(name, 9)} — ${CAND_LABEL[name]}`);

const countryShapeRows = [];
const shapeNames = ['cur_mid', 'N5_mm', 'N_mm', 'normal', 'gamma15', 'hadwiger', 'cm', 'skewnorm'];
for (const iso of isoList) {
  const row = [iso];
  for (const name of shapeNames) {
    const di = [];
    for (const y of sampleYears) {
      const r = resBy[iso][y];
      if (r && r.metrics[name]) di.push(r.metrics[name].di);
    }
    row.push(fmt(mean(di), 2));
  }
  countryShapeRows.push(row);
}
const countryHeaders = ['страна'];
for (const name of shapeNames) countryHeaders.push(name);
printTable('2g. Средний DI (%) по странам (все годы выборки)', countryHeaders, countryShapeRows);

// Асимметрия: средняя асимметрия свободной skew-normal
const alphas = [];
for (const r of results) {
  // α не хранится в results; считаем асимметрию наблюдаемых долей напрямую
  const o = obs[r.iso][r.year];
  let m3 = 0;
  const m = meanOfShares(o.p);
  for (let i = 0; i < NB; i++) m3 += o.p[i] * Math.pow(MID[i] - m, 3);
  alphas.push(m3 / Math.pow(varOfShares(o.p), 1.5));
}
console.log(`   Асимметрия наблюдаемого распределения по группам (3-й момент/SD³): среднее ${fmt(mean(alphas), 2)}, p10 ${fmt(quantile(alphas, 0.1), 2)}, p90 ${fmt(quantile(alphas, 0.9), 2)}`);

// ============================================================================
// 8. Сценарии модели 2025–2100: MAC-траектория × форма
// ============================================================================

const SCEN = ['cur_mid', 'cur_bin', 'N5_traj', 'N_traj', 'G_traj', 'H_traj', 'N_orac', 'G_orac', 'H_orac'];
const SCEN_LABEL = {
  cur_mid: 'текущая: MAC=const(2025), σ=5, центр группы',
  cur_bin: 'MAC=const(2025), σ=5, интеграл',
  N5_traj: 'MAC(t) по формуле, σ=5, усеч. нормаль',
  N_traj: 'MAC(t) по формуле, σ_c, усеч. нормаль',
  G_traj: 'MAC(t) по формуле, SD*_c, гамма сдвиг 15',
  H_traj: 'MAC(t) по формуле, SD*_c, Хадвигер',
  N_orac: 'MAC ООН (оракул), σ_c, усеч. нормаль',
  G_orac: 'MAC ООН (оракул), SD*_c, гамма сдвиг 15',
  H_orac: 'MAC ООН (оракул), SD*_c, Хадвигер',
};

const scenRes = {};
for (const name of SCEN) scenRes[name] = [];
const scenByCountry = {};
for (const iso of isoList) {
  if (!info[iso] || !Number.isFinite(info[iso].sigmaMm) || !Number.isFinite(info[iso].sdStar)) continue;
  scenByCountry[iso] = {};
  for (const name of SCEN) scenByCountry[iso][name] = [];
  const it = info[iso];
  for (const y of sampleYears) {
    if (y < 2025 || y > 2100) continue;
    const o = obs[iso][y];
    if (!o) continue;
    const macTraj = it.mac0 + (it.mac1 - it.mac0) * gFun((y - Y0) / SPAN, it.cMac);
    const macTrue = o.macTarget;
    const q = {};
    q.cur_mid = sharesNormalMid(it.mac0, SIGMA_CURRENT);
    q.cur_bin = sharesNormalBin(it.mac0, SIGMA_CURRENT);
    q.N5_traj = solveMean('normal', SIGMA_CURRENT, macTraj).q;
    q.N_traj = solveMean('normal', it.sigmaMm, macTraj).q;
    q.G_traj = solveMean('gamma15', it.sdStar, macTraj).q;
    q.H_traj = solveMean('hadwiger', it.sdStar, macTraj).q;
    q.N_orac = solveMean('normal', it.sigmaMm, macTrue).q;
    q.G_orac = solveMean('gamma15', it.sdStar, macTrue).q;
    q.H_orac = solveMean('hadwiger', it.sdStar, macTrue).q;
    for (const name of SCEN) {
      if (!q[name]) continue;
      const m = evaluateShape(o.p, q[name], o.wReal);
      scenRes[name].push(m);
      scenByCountry[iso][name].push(m);
    }
  }
}

const scenPoolRows = [];
for (const name of SCEN) {
  const list = scenRes[name];
  const di = [];
  const plus = [];
  const minus = [];
  const real = [];
  for (const m of list) {
    di.push(m.di);
    plus.push(Math.abs(m.plus));
    minus.push(Math.abs(m.minus));
    real.push(Math.abs(m.real));
  }
  scenPoolRows.push([
    name,
    fmt(mean(di), 2),
    fmt(maxOf(di), 2),
    fmt(mean(plus), 2),
    fmt(maxOf(absAll(plus)), 2),
    fmt(mean(minus), 2),
    fmt(maxOf(absAll(minus)), 2),
    anyReal ? fmt(mean(real), 2) : '—',
  ]);
}
printTable(
  '3a. Модель 2025–2100 против ООН при верной TFR: ошибка формы и рождений (%, по странам и годам 2025–2100); веса женщин: старше/моложе/факт',
  ['сценарий', 'DI ср.', 'DI макс', 'старше ср.', 'старше макс', 'моложе ср.', 'моложе макс', 'факт ср.'],
  scenPoolRows
);
for (const name of SCEN) console.log(`   ${padR(name, 8)} — ${SCEN_LABEL[name]}`);

const scenCountryRows = [];
const scenShow = ['cur_mid', 'N5_traj', 'N_traj', 'G_traj', 'H_traj', 'N_orac'];
for (const iso of isoList) {
  if (!scenByCountry[iso]) continue;
  const row = [iso];
  for (const name of scenShow) {
    const vals = [];
    for (const m of scenByCountry[iso][name]) vals.push(anyReal && Number.isFinite(m.real) ? Math.abs(m.real) : m.worst);
    row.push(fmt(mean(vals), 2) + '/' + fmt(maxOf(vals), 1));
  }
  scenCountryRows.push(row);
}
const scenHeaders = ['страна'];
for (const name of scenShow) scenHeaders.push(name);
printTable(
  '3b. |Δ рождений| по странам, % (среднее/максимум за 2025–2100; веса: ' + (anyReal ? 'факт' : 'худшее из старше/моложе') + ')',
  scenHeaders,
  scenCountryRows
);

// ============================================================================
// 9. Выводы и параметры по странам (таблица, JSON, CSV)
// ============================================================================

const paramRows = [];
const paramList = [];
for (const iso of isoList) {
  const it = info[iso];
  if (!it) continue;
  const item = {
    iso,
    stage: it.stage,
    tfr2025: Number(it.tfr0.toFixed(3)),
    tfr2100: Number(it.tfr1.toFixed(3)),
    c_tfr: Number(it.cTfr.toFixed(2)),
    mac2025: Number(it.mac0.toFixed(2)),
    mac2100: Number(it.mac1.toFixed(2)),
    c_mac: Number(it.cMac.toFixed(2)),
    rmse_mac_exp: Number(it.rmseExp.toFixed(3)),
    sigma_normal_mm: Number(it.sigmaMm.toFixed(2)),
    sd_star: Number(it.sdStar.toFixed(2)),
  };
  paramList.push(item);
  paramRows.push([
    iso,
    fmt(it.tfr0, 2),
    fmt(it.tfr1, 2),
    fmt(it.cTfr, 2),
    fmt(it.mac0, 2),
    fmt(it.mac1, 2),
    fmt(it.cMac, 2),
    fmt(it.sigmaMm, 2),
    fmt(it.sdStar, 2),
  ]);
}
printTable(
  '4. Параметры по странам для модели (σ и SD* — средние за 2025–2100)',
  ['страна', 'TFR25', 'TFR100', 'c TFR', 'MAC25', 'MAC100', 'c MAC', 'σ усеч.нормали', 'SD* (Шеппард)'],
  paramRows
);

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'population_mac_params.json'), JSON.stringify(paramList, null, 2));
let csv = 'iso,stage,tfr2025,tfr2100,c_tfr,mac2025,mac2100,c_mac,rmse_mac_exp,sigma_normal_mm,sd_star\n';
for (const item of paramList) {
  csv += [
    item.iso,
    '"' + item.stage + '"',
    item.tfr2025,
    item.tfr2100,
    item.c_tfr,
    item.mac2025,
    item.mac2100,
    item.c_mac,
    item.rmse_mac_exp,
    item.sigma_normal_mm,
    item.sd_star,
  ].join(',') + '\n';
}
fs.writeFileSync(path.join(outDir, 'population_mac_params.csv'), csv);

console.log('\n=== Выводы (автоматически) ===');
const deltas = [];
const fracs = [];
const cs = [];
const rConst = [];
const rLin = [];
const rExp = [];
for (const iso of isoList) {
  if (!info[iso]) continue;
  deltas.push(info[iso].delta);
  fracs.push(info[iso].frac2050);
  cs.push(info[iso].cMac);
  rConst.push(info[iso].rmseConst);
  rLin.push(info[iso].rmseLin);
  rExp.push(info[iso].rmseExp);
}
console.log(`- MAC 2025→2100: Δ медиана ${fmt(quantile(deltas, 0.5), 2)} лет (p10 ${fmt(quantile(deltas, 0.1), 2)}, p90 ${fmt(quantile(deltas, 0.9), 2)}); доля изменения к 2050: медиана ${fmt(quantile(fracs, 0.5), 2)}.`);
console.log(`- RMSE траектории MAC (лет): const ${fmt(mean(rConst), 2)}, линейная к цели ${fmt(mean(rLin), 2)}, с затуханием c ${fmt(mean(rExp), 2)}; c: медиана ${fmt(quantile(cs, 0.5), 2)}.`);
const curRow = scenRes.cur_mid;
const bestRow = scenRes.N_traj;
const curWorst = [];
const bestWorst = [];
for (const m of curRow) curWorst.push(anyReal && Number.isFinite(m.real) ? Math.abs(m.real) : m.worst);
for (const m of bestRow) bestWorst.push(anyReal && Number.isFinite(m.real) ? Math.abs(m.real) : m.worst);
console.log(`- Ошибка рождений (${anyReal ? 'факт. структура женщин' : 'наклон ±' + WEIGHT_RATE}): текущая модель ср. ${fmt(mean(curWorst), 2)}% (макс ${fmt(maxOf(curWorst), 2)}%); MAC(t)+σ_c ср. ${fmt(mean(bestWorst), 2)}% (макс ${fmt(maxOf(bestWorst), 2)}%).`);
console.log(`- Файлы параметров: ${path.join(outDir, 'population_mac_params.json')} и .csv`);

if (warnings.length > 0) {
  console.log('\nПредупреждения:');
  for (const w of warnings) console.log('  - ' + w);
}
